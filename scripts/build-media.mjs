#!/usr/bin/env node
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import sharp from 'sharp'
import exifr from 'exifr'

const REPO_ROOT = process.cwd()
const DRIVE_ORIGINALS_DIR = path.resolve(REPO_ROOT, '.cache', 'originals', 'files')
const DRIVE_META_PATH = path.resolve(REPO_ROOT, '.cache', 'originals', 'drive-meta.json')
const STARTER_DIR = path.resolve(REPO_ROOT, 'starter')
const CACHE_ROOT = path.resolve(REPO_ROOT, '.cache', 'derived', 'v1')
const GENERATED_ROOT = path.resolve(REPO_ROOT, '.generated')
const MEDIA_OUT = path.join(GENERATED_ROOT, 'media')

const WIDTHS = [480, 960, 1600, 2400]
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif', '.avif'])
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm'])
const AUDIO_EXTS = new Set(['.mp3', '.m4a', '.wav'])
const CONCURRENCY = Math.max(2, Math.min(4, os.cpus().length))
const WARN_BYTES = 800 * 1024 * 1024 // 800 MB (GitHub Pages cap is 1 GB)

function resolveSources() {
  if (process.env.PHOTOS_DIR) {
    return [
      {
        dir: path.resolve(REPO_ROOT, process.env.PHOTOS_DIR),
        isDrive: false,
        label: process.env.PHOTOS_DIR,
      },
    ]
  }
  if (process.env.GDRIVE_FOLDER_ID?.trim()) {
    return [
      {
        dir: DRIVE_ORIGINALS_DIR,
        isDrive: true,
        label: '.cache/originals/files',
      },
      {
        dir: STARTER_DIR,
        isDrive: false,
        label: 'starter',
      },
    ]
  }
  return [
    {
      dir: STARTER_DIR,
      isDrive: false,
      label: 'starter',
    },
  ]
}

function hasCmd(cmd) {
  const res = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], {
    stdio: 'ignore',
  })
  return res.status === 0
}

const HAS_FFMPEG = hasCmd('ffmpeg')
const HAS_FFPROBE = hasCmd('ffprobe')
const HAS_HEIF_CONVERT = hasCmd('heif-convert')
const HAS_SIPS = process.platform === 'darwin' && hasCmd('sips')

async function sha256File(filePath) {
  const hash = crypto.createHash('sha256')
  const stream = fs.createReadStream(filePath)
  for await (const chunk of stream) {
    hash.update(chunk)
  }
  return hash.digest('hex').slice(0, 16)
}

function slugify(name) {
  const base = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return base || encodeURIComponent(name.toLowerCase())
}

function parseDateString(value) {
  if (!value) return null
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString()
  }
  if (typeof value !== 'string') return null
  // Handle EXIF / Drive imageMediaMetadata.time format: "YYYY:MM:DD HH:MM:SS"
  const normalized = value.trim().replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3')
  const parsed = new Date(normalized)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
}

const MONTHS = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
}

function makeUtcDateIso(year, monthIndex, day) {
  if (year < 1970 || year > 2100) return null
  const d = new Date(Date.UTC(year, monthIndex, day))
  if (
    Number.isNaN(d.getTime()) ||
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== monthIndex ||
    d.getUTCDate() !== day
  ) {
    return null
  }
  return d.toISOString()
}

function parseModifiedText(value, anchorIso) {
  if (typeof value !== 'string') return null
  const text = value.replace(/[\u00a0\u202f\s]+/g, ' ').trim()
  if (!text) return null

  // ISO date: YYYY-MM-DD
  let m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (m) {
    return makeUtcDateIso(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  }

  // US numeric date: M/D/YYYY or M/D/YY
  m = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/)
  if (m) {
    const rawYear = Number(m[3])
    const year = m[3].length === 2 ? (rawYear < 70 ? 2000 + rawYear : 1900 + rawYear) : rawYear
    return makeUtcDateIso(year, Number(m[1]) - 1, Number(m[2]))
  }

  // "Dec 9, 2025" / "December 9, 2025"
  m = text.match(/^([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/)
  if (m) {
    const month = MONTHS[m[1].toLowerCase()]
    if (month !== undefined) {
      return makeUtcDateIso(Number(m[3]), month, Number(m[2]))
    }
  }

  // "9 Dec 2025" / "9 December 2025"
  m = text.match(/^(\d{1,2})\s+([A-Za-z]+)\.?,?\s+(\d{4})$/)
  if (m) {
    const month = MONTHS[m[2].toLowerCase()]
    if (month !== undefined) {
      return makeUtcDateIso(Number(m[3]), month, Number(m[1]))
    }
  }

  // Month + day without year ("Dec 9" or "9 Dec") anchored to cached firstSeen (never "now")
  if (anchorIso) {
    const anchor = new Date(anchorIso)
    if (!Number.isNaN(anchor.getTime())) {
      let month
      let day
      m = text.match(/^([A-Za-z]+)\.?\s+(\d{1,2})$/)
      if (m) {
        month = MONTHS[m[1].toLowerCase()]
        day = Number(m[2])
      } else {
        m = text.match(/^(\d{1,2})\s+([A-Za-z]+)\.?$/)
        if (m) {
          day = Number(m[1])
          month = MONTHS[m[2].toLowerCase()]
        }
      }
      if (month !== undefined && Number.isFinite(day)) {
        let year = anchor.getUTCFullYear()
        const candidateMs = Date.UTC(year, month, day)
        if (candidateMs > anchor.getTime() + 86400_000) {
          year -= 1
        }
        return makeUtcDateIso(year, month, day)
      }
    }
  }

  // Time-only strings ("1:33 am") or relative labels ("Yesterday") fall back to firstSeen
  return null
}

async function resolveDate(absPath, exifDate, driveEntry) {
  if (exifDate) return exifDate
  const drivePhotoDate = parseDateString(driveEntry?.imageMediaMetadataTime)
  if (drivePhotoDate) return drivePhotoDate
  const driveCreatedDate = parseDateString(driveEntry?.createdTime)
  if (driveCreatedDate) return driveCreatedDate
  const firstSeenDate = parseDateString(driveEntry?.firstSeen)
  const driveModifiedTextDate = parseModifiedText(driveEntry?.modifiedText, firstSeenDate)
  if (driveModifiedTextDate) return driveModifiedTextDate
  if (firstSeenDate) return firstSeenDate
  const stat = await fsp.stat(absPath)
  return stat.mtime.toISOString()
}

async function readExifDate(filePath) {
  try {
    const data = await exifr.parse(filePath, {
      pick: ['DateTimeOriginal', 'CreateDate'],
    })
    const dt = data?.DateTimeOriginal ?? data?.CreateDate
    return parseDateString(dt)
  } catch {
    return null
  }
}

function rgbToHex(r, g, b) {
  const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)))
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('')
  )
}

async function computeDominantColor(sharpInstance) {
  const { data, info } = await sharpInstance
    .clone()
    .resize(36, 36, { fit: 'inside' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })

  let weightedR = 0
  let weightedG = 0
  let weightedB = 0
  let totalWeight = 0

  let sumR = 0
  let sumG = 0
  let sumB = 0
  const pixelCount = info.width * info.height

  for (let i = 0; i < data.length; i += 3) {
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]
    sumR += r
    sumG += g
    sumB += b

    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    const sat = max === 0 ? 0 : (max - min) / max
    const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255

    // Favor mid-tone chromatic pixels so the photo's glow reads softly against #05060a.
    if (lum > 0.08 && lum < 0.94) {
      const lumWeight = 1 - Math.abs(lum - 0.5) * 1.1
      const weight = (0.2 + sat * 2.4) * Math.max(0.15, lumWeight)
      weightedR += r * weight
      weightedG += g * weight
      weightedB += b * weight
      totalWeight += weight
    }
  }

  let r = totalWeight > 0 ? weightedR / totalWeight : sumR / Math.max(1, pixelCount)
  let g = totalWeight > 0 ? weightedG / totalWeight : sumG / Math.max(1, pixelCount)
  let b = totalWeight > 0 ? weightedB / totalWeight : sumB / Math.max(1, pixelCount)

  // Ensure near-black frames still cast a subtle cool night glow.
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
  if (lum < 0.14) {
    const boost = (0.18 - lum) * 255
    r = Math.min(255, r + boost * 0.65)
    g = Math.min(255, g + boost * 0.78)
    b = Math.min(255, b + boost * 1.15)
  }

  return rgbToHex(r, g, b)
}

async function decodeHeicToTempPng(filePath, tempDir) {
  const outBase = path.join(tempDir, 'decoded.png')

  if (HAS_HEIF_CONVERT) {
    const res = spawnSync('heif-convert', ['-q', '100', filePath, outBase], {
      encoding: 'utf8',
    })
    if (res.status === 0) {
      if (fs.existsSync(outBase)) return outBase
      const alt = path.join(tempDir, 'decoded-1.png')
      if (fs.existsSync(alt)) return alt
      const files = (await fsp.readdir(tempDir)).filter((f) => f.endsWith('.png')).sort()
      if (files.length > 0) return path.join(tempDir, files[0])
    }
  }

  if (HAS_SIPS) {
    const res = spawnSync('sips', ['-s', 'format', 'png', filePath, '--out', outBase], {
      encoding: 'utf8',
    })
    if (res.status === 0 && fs.existsSync(outBase)) {
      return outBase
    }
  }

  if (HAS_FFMPEG) {
    const res = spawnSync(
      'ffmpeg',
      ['-y', '-loglevel', 'error', '-i', filePath, '-frames:v', '1', outBase],
      { encoding: 'utf8' }
    )
    if (res.status === 0 && fs.existsSync(outBase)) {
      return outBase
    }
  }

  throw new Error(
    `Cannot decode HEIC file "${filePath}". Install libheif-examples (heif-convert) on Linux or use macOS sips.`
  )
}

async function loadSharpSource(filePath, tempDir) {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.heic' || ext === '.heif') {
    try {
      const testBuf = await sharp(filePath).rotate().resize(16).png().toBuffer()
      if (testBuf.length > 0) {
        return sharp(filePath).rotate()
      }
    } catch {
      const pngPath = await decodeHeicToTempPng(filePath, tempDir)
      return sharp(pngPath).rotate()
    }
  }
  return sharp(filePath).rotate()
}

function targetWidths(originalWidth) {
  const chosen = WIDTHS.filter((w) => w <= originalWidth)
  if (chosen.length === 0) {
    return [originalWidth]
  }
  const largest = chosen[chosen.length - 1]
  // Include original width if meaningfully larger than the last bucket and under 2400 (never upscaling).
  if (originalWidth < WIDTHS[WIDTHS.length - 1] && originalWidth > largest * 1.15) {
    chosen.push(originalWidth)
  }
  return chosen
}

async function generateImageVariants(sharpRotated, cacheDir, filePrefix) {
  // Normalise to oriented sRGB PNG buffer first; metadata (EXIF/GPS/XMP) is stripped by sharp by default.
  const { data: rawNorm, info } = await sharpRotated
    .clone()
    .toColourspace('srgb')
    .png()
    .toBuffer({ resolveWithObject: true })

  const width = info.width
  const height = info.height
  const base = sharp(rawNorm)

  const dominantColor = await computeDominantColor(base)

  const blurBuf = await base
    .clone()
    .resize(16, null, { withoutEnlargement: true })
    .webp({ quality: 28 })
    .toBuffer()
  const blurDataUrl = `data:image/webp;base64,${blurBuf.toString('base64')}`

  const widths = targetWidths(width)
  const files = []
  const variants = { avif: [], webp: [] }

  for (const w of widths) {
    const resized = base.clone().resize(w, null, { withoutEnlargement: true })

    const avifName = `${filePrefix}-${w}.avif`
    await resized.clone().avif({ quality: 52, effort: 4 }).toFile(path.join(cacheDir, avifName))
    files.push(avifName)
    variants.avif.push({ w, file: avifName })

    const webpName = `${filePrefix}-${w}.webp`
    await resized.clone().webp({ quality: 80 }).toFile(path.join(cacheDir, webpName))
    files.push(webpName)
    variants.webp.push({ w, file: webpName })
  }

  return { width, height, dominantColor, blurDataUrl, variants, files }
}

function probeMedia(filePath) {
  if (!HAS_FFPROBE) return null
  const res = spawnSync(
    'ffprobe',
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { encoding: 'utf8' }
  )
  if (res.status !== 0 || !res.stdout) return null
  try {
    return JSON.parse(res.stdout)
  } catch {
    return null
  }
}

function readWavDuration(filePath) {
  try {
    const buf = fs.readFileSync(filePath)
    if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') return null
    const byteRate = buf.readUInt32LE(28)
    let offset = 12
    while (offset + 8 <= buf.length) {
      const id = buf.toString('ascii', offset, offset + 4)
      const size = buf.readUInt32LE(offset + 4)
      if (id === 'data' && byteRate > 0) {
        return size / byteRate
      }
      offset += 8 + size + (size % 2)
    }
  } catch {
    // ignore malformed wav
  }
  return null
}

async function processImage(filePath, hash) {
  const cacheDir = path.join(CACHE_ROOT, hash)
  const metaPath = path.join(cacheDir, 'meta.json')

  if (fs.existsSync(metaPath)) {
    try {
      const cached = JSON.parse(await fsp.readFile(metaPath, 'utf8'))
      const allExist =
        cached.type === 'image' &&
        Array.isArray(cached.files) &&
        cached.files.every((f) => fs.existsSync(path.join(cacheDir, f)))
      if (allExist) {
        return { meta: cached, cacheDir, hit: true }
      }
    } catch {
      // rebuild cache entry
    }
  }

  await fsp.mkdir(cacheDir, { recursive: true })
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'photos-build-'))
  try {
    const exifDate = await readExifDate(filePath)
    const rotated = await loadSharpSource(filePath, tempDir)
    const generated = await generateImageVariants(rotated, cacheDir, hash)
    const meta = {
      type: 'image',
      exifDate,
      ...generated,
    }
    await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2))
    return { meta, cacheDir, hit: false }
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true })
  }
}

async function processVideo(filePath, hash) {
  const cacheDir = path.join(CACHE_ROOT, hash)
  const metaPath = path.join(cacheDir, 'meta.json')
  const ext = path.extname(filePath).toLowerCase()
  const videoFile = `${hash}${ext}`

  if (fs.existsSync(metaPath)) {
    try {
      const cached = JSON.parse(await fsp.readFile(metaPath, 'utf8'))
      const allExist =
        cached.type === 'video' &&
        Array.isArray(cached.files) &&
        cached.files.every((f) => fs.existsSync(path.join(cacheDir, f)))
      if (allExist) {
        return { meta: cached, cacheDir, hit: true }
      }
    } catch {
      // rebuild
    }
  }

  await fsp.mkdir(cacheDir, { recursive: true })
  await fsp.copyFile(filePath, path.join(cacheDir, videoFile))

  const probe = probeMedia(filePath)
  const videoStream = probe?.streams?.find((s) => s.codec_type === 'video')
  let width = Number(videoStream?.width) || 1280
  let height = Number(videoStream?.height) || 720

  const rotation =
    Number(videoStream?.tags?.rotate) ||
    Number(
      videoStream?.side_data_list?.find((d) => typeof d.rotation === 'number')?.rotation
    ) ||
    0
  if (Math.abs(rotation) === 90 || Math.abs(rotation) === 270) {
    ;[width, height] = [height, width]
  }

  const duration = Number(probe?.format?.duration) || null
  const exifDate = parseDateString(probe?.format?.tags?.creation_time)

  let poster = null
  const files = [videoFile]

  if (HAS_FFMPEG) {
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'photos-vid-'))
    try {
      const posterRaw = path.join(tempDir, 'poster.png')
      const seekSec = duration && duration < 1 ? '0' : '0.4'
      let res = spawnSync(
        'ffmpeg',
        ['-y', '-loglevel', 'error', '-ss', seekSec, '-i', filePath, '-frames:v', '1', posterRaw],
        { encoding: 'utf8' }
      )
      if (res.status !== 0 || !fs.existsSync(posterRaw)) {
        res = spawnSync(
          'ffmpeg',
          ['-y', '-loglevel', 'error', '-i', filePath, '-frames:v', '1', posterRaw],
          { encoding: 'utf8' }
        )
      }
      if (res.status === 0 && fs.existsSync(posterRaw)) {
        const generated = await generateImageVariants(
          sharp(posterRaw).rotate(),
          cacheDir,
          `${hash}-poster`
        )
        width = generated.width
        height = generated.height
        poster = {
          blurDataUrl: generated.blurDataUrl,
          dominantColor: generated.dominantColor,
          variants: generated.variants,
        }
        files.push(...generated.files)
      }
    } finally {
      await fsp.rm(tempDir, { recursive: true, force: true })
    }
  }

  const meta = {
    type: 'video',
    exifDate,
    srcFile: videoFile,
    width,
    height,
    duration,
    dominantColor: poster?.dominantColor || '#4d5c8a',
    blurDataUrl: poster?.blurDataUrl || null,
    variants: poster?.variants || null,
    files,
  }
  await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2))
  return { meta, cacheDir, hit: false }
}

async function processAudio(filePath, hash) {
  const cacheDir = path.join(CACHE_ROOT, hash)
  const metaPath = path.join(cacheDir, 'meta.json')
  const ext = path.extname(filePath).toLowerCase()
  const audioFile = `${hash}${ext}`

  if (fs.existsSync(metaPath)) {
    try {
      const cached = JSON.parse(await fsp.readFile(metaPath, 'utf8'))
      const allExist =
        cached.type === 'audio' &&
        Array.isArray(cached.files) &&
        cached.files.every((f) => fs.existsSync(path.join(cacheDir, f)))
      if (allExist) {
        return { meta: cached, cacheDir, hit: true }
      }
    } catch {
      // rebuild
    }
  }

  await fsp.mkdir(cacheDir, { recursive: true })
  await fsp.copyFile(filePath, path.join(cacheDir, audioFile))

  const probe = probeMedia(filePath)
  let duration = Number(probe?.format?.duration) || null
  if (!duration && ext === '.wav') {
    duration = readWavDuration(filePath)
  }

  const meta = {
    type: 'audio',
    exifDate: null,
    srcFile: audioFile,
    duration,
    width: 4,
    height: 3,
    dominantColor: '#5c6b9c',
    files: [audioFile],
  }
  await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2))
  return { meta, cacheDir, hit: false }
}

async function collectAlbumFiles(albumDir) {
  const out = []
  async function walk(dir) {
    const entries = await fsp.readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(full)
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase()
        if (IMAGE_EXTS.has(ext) || VIDEO_EXTS.has(ext) || AUDIO_EXTS.has(ext)) {
          out.push(full)
        }
      }
    }
  }
  await walk(albumDir)
  return out
}

async function mapConcurrent(items, limit, fn) {
  const results = new Array(items.length)
  let nextIndex = 0
  async function worker() {
    while (nextIndex < items.length) {
      const idx = nextIndex++
      results[idx] = await fn(items[idx], idx)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

function prefixVariants(variants) {
  if (!variants) return null
  return {
    avif: variants.avif.map((v) => ({ w: v.w, src: `media/${v.file}` })),
    webp: variants.webp.map((v) => ({ w: v.w, src: `media/${v.file}` })),
  }
}

async function dirSizeBytes(dirPath) {
  let total = 0
  if (!fs.existsSync(dirPath)) return 0
  async function walk(dir) {
    const entries = await fsp.readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(full)
      } else if (entry.isFile()) {
        const st = await fsp.stat(full)
        total += st.size
      }
    }
  }
  await walk(dirPath)
  return total
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

async function main() {
  const started = Date.now()
  const sources = resolveSources()
  const hasDriveSource = sources.some((s) => s.isDrive)

  let driveMeta = { albumFolderTitles: {}, files: {} }
  if (hasDriveSource && fs.existsSync(DRIVE_META_PATH)) {
    try {
      driveMeta = JSON.parse(await fsp.readFile(DRIVE_META_PATH, 'utf8'))
    } catch {
      driveMeta = { albumFolderTitles: {}, files: {} }
    }
  }

  await fsp.rm(GENERATED_ROOT, { recursive: true, force: true })
  await fsp.mkdir(MEDIA_OUT, { recursive: true })
  await fsp.mkdir(CACHE_ROOT, { recursive: true })

  const existingSources = sources.filter((s) => fs.existsSync(s.dir))
  if (existingSources.length === 0) {
    console.warn(`Photos directory not found: ${sources.map((s) => s.dir).join(', ')}`)
    console.warn('Run `npm run build:fixtures` or configure GDRIVE_FOLDER_ID.')
    await fsp.writeFile(
      path.join(GENERATED_ROOT, 'manifest.json'),
      JSON.stringify({ ambient: null, albums: [] }, null, 2)
    )
    return
  }

  let ambient = null
  for (const source of existingSources) {
    const ambientPath = path.join(source.dir, '_ambient.mp3')
    if (fs.existsSync(ambientPath) && fs.statSync(ambientPath).isFile()) {
      const hash = await sha256File(ambientPath)
      const ambientOutName = `ambient-${hash}.mp3`
      await fsp.copyFile(ambientPath, path.join(MEDIA_OUT, ambientOutName))
      ambient = `media/${ambientOutName}`
      break
    }
  }

  const driveAlbumNames = new Map() // normalized title -> original Drive album title
  const albumPlans = []

  for (const source of sources) {
    if (!fs.existsSync(source.dir)) {
      if (source.isDrive) {
        console.warn(`Drive originals directory not found: ${source.dir} (run fetch:drive first).`)
      }
      continue
    }

    const rootEntries = await fsp.readdir(source.dir, { withFileTypes: true })
    const albumDirs = rootEntries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('_'))
      .map((e) => ({
        dirName: e.name,
        title: source.isDrive ? (driveMeta.albumFolderTitles?.[e.name] ?? e.name) : e.name,
        dir: path.join(source.dir, e.name),
        source,
      }))

    for (const albumInfo of albumDirs) {
      const files = await collectAlbumFiles(albumInfo.dir)
      if (files.length === 0) continue

      const key = albumInfo.title.trim().toLowerCase()
      if (source.isDrive) {
        if (!driveAlbumNames.has(key)) {
          driveAlbumNames.set(key, albumInfo.title)
        }
      } else if (driveAlbumNames.has(key)) {
        console.log(
          `Album name clash "${albumInfo.title}": Drive album "${driveAlbumNames.get(key)}" overrides ${source.label} album.`
        )
        continue
      }

      albumPlans.push({ ...albumInfo, files })
    }
  }

  let cacheHits = 0
  let cacheMisses = 0
  const usedSlugs = new Set()
  const albums = []

  for (const albumInfo of albumPlans) {
    const { files, source } = albumInfo

    const processed = await mapConcurrent(files, CONCURRENCY, async (filePath) => {
      const ext = path.extname(filePath).toLowerCase()
      const hash = await sha256File(filePath)
      const relPath = path.relative(source.dir, filePath).split(path.sep).join('/')
      const driveEntry = source.isDrive ? (driveMeta.files?.[relPath] ?? null) : null

      let res
      if (IMAGE_EXTS.has(ext)) {
        res = await processImage(filePath, hash)
      } else if (VIDEO_EXTS.has(ext)) {
        res = await processVideo(filePath, hash)
      } else {
        res = await processAudio(filePath, hash)
      }

      if (res.hit) cacheHits++
      else cacheMisses++

      for (const f of res.meta.files) {
        await fsp.copyFile(path.join(res.cacheDir, f), path.join(MEDIA_OUT, f))
      }

      const date = await resolveDate(filePath, res.meta.exifDate, driveEntry)
      const rawName = driveEntry?.name || path.basename(filePath)
      const baseName = path.basename(rawName, path.extname(rawName))

      if (res.meta.type === 'image') {
        return {
          id: hash.slice(0, 8),
          type: 'image',
          title: baseName,
          date,
          width: res.meta.width,
          height: res.meta.height,
          dominantColor: res.meta.dominantColor,
          blurDataUrl: res.meta.blurDataUrl,
          variants: prefixVariants(res.meta.variants),
        }
      }

      if (res.meta.type === 'video') {
        return {
          id: hash.slice(0, 8),
          type: 'video',
          title: baseName,
          date,
          width: res.meta.width,
          height: res.meta.height,
          duration: res.meta.duration,
          dominantColor: res.meta.dominantColor,
          blurDataUrl: res.meta.blurDataUrl,
          src: `media/${res.meta.srcFile}`,
          variants: prefixVariants(res.meta.variants),
        }
      }

      return {
        id: hash.slice(0, 8),
        type: 'audio',
        title: baseName,
        date,
        width: res.meta.width,
        height: res.meta.height,
        duration: res.meta.duration,
        dominantColor: res.meta.dominantColor,
        src: `media/${res.meta.srcFile}`,
      }
    })

    // Sort newest first; deterministic tie-breaker on title then id
    processed.sort((a, b) => {
      const diff = new Date(b.date).getTime() - new Date(a.date).getTime()
      if (diff !== 0) return diff
      return a.title.localeCompare(b.title) || a.id.localeCompare(b.id)
    })

    // Ensure unique item IDs inside an album
    const usedIds = new Set()
    for (const item of processed) {
      let id = item.id
      let n = 2
      while (usedIds.has(id)) {
        id = `${item.id}-${n++}`
      }
      usedIds.add(id)
      item.id = id
    }

    let slug = slugify(albumInfo.title)
    let n = 2
    while (usedSlugs.has(slug)) {
      slug = `${slugify(albumInfo.title)}-${n++}`
    }
    usedSlugs.add(slug)

    const cover =
      processed.find((i) => i.type === 'image') ||
      processed.find((i) => i.type === 'video' && i.variants) ||
      processed[0]

    albums.push({
      slug,
      title: albumInfo.title,
      newestDate: processed[0].date,
      count: processed.length,
      coverId: cover.id,
      items: processed,
    })
  }

  // Sort albums newest-first by their newest item
  albums.sort((a, b) => {
    const diff = new Date(b.newestDate).getTime() - new Date(a.newestDate).getTime()
    if (diff !== 0) return diff
    return a.title.localeCompare(b.title)
  })

  const manifest = {
    ambient,
    albums,
  }

  await fsp.writeFile(path.join(GENERATED_ROOT, 'manifest.json'), JSON.stringify(manifest))

  const mediaBytes = await dirSizeBytes(GENERATED_ROOT)
  const elapsed = ((Date.now() - started) / 1000).toFixed(2)
  const totalItems = albums.reduce((sum, a) => sum + a.count, 0)
  const sourceLabels = existingSources.map((s) => path.relative(REPO_ROOT, s.dir) || '.').join(' + ')
  console.log(
    `Built media manifest from ${sourceLabels}: ` +
      `${albums.length} album(s), ${totalItems} item(s) ` +
      `(${cacheHits} cached, ${cacheMisses} processed) in ${elapsed}s · output ${formatBytes(mediaBytes)}`
  )

  if (mediaBytes > WARN_BYTES) {
    const msg = `Generated media output is ${formatBytes(mediaBytes)} (exceeds 800 MB warning threshold; GitHub Pages cap is 1 GB).`
    console.warn(`WARNING: ${msg}`)
    if (process.env.GITHUB_ACTIONS) {
      console.log(`::warning::${msg}`)
    }
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
