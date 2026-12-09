#!/usr/bin/env node
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { GoogleAuth } from 'google-auth-library'

const REPO_ROOT = process.cwd()
const ORIGINALS_ROOT = path.resolve(REPO_ROOT, '.cache', 'originals')
const FILES_DIR = path.join(ORIGINALS_ROOT, 'files')
const META_PATH = path.join(ORIGINALS_ROOT, 'drive-meta.json')
const FINGERPRINT_PATH = path.join(ORIGINALS_ROOT, 'fingerprint.txt')

const DRIVE_API = 'https://www.googleapis.com/drive/v3/files'
const FOLDER_MIME = 'application/vnd.google-apps.folder'
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif', '.avif'])
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm'])
const AUDIO_EXTS = new Set(['.mp3', '.m4a', '.wav'])
const CONCURRENCY = 4

function isSupportedMedia(filename) {
  const ext = path.extname(filename).toLowerCase()
  return IMAGE_EXTS.has(ext) || VIDEO_EXTS.has(ext) || AUDIO_EXTS.has(ext)
}

function sanitizeSegment(name) {
  return name.replace(/[/\0]/g, '-')
}

function parseServiceAccountKey(raw) {
  const trimmed = raw.trim()
  if (trimmed.startsWith('{')) {
    return JSON.parse(trimmed)
  }
  if ((trimmed.startsWith('/') || trimmed.startsWith('.')) && fs.existsSync(trimmed)) {
    return JSON.parse(fs.readFileSync(trimmed, 'utf8'))
  }
  // Support base64-encoded service account JSON
  const decoded = Buffer.from(trimmed, 'base64').toString('utf8').trim()
  if (decoded.startsWith('{')) {
    return JSON.parse(decoded)
  }
  throw new Error('GDRIVE_SA_KEY must be a service account JSON string, base64-encoded JSON, or file path.')
}

async function getAccessToken(saKeyRaw) {
  const credentials = parseServiceAccountKey(saKeyRaw)
  const auth = new GoogleAuth({
    credentials,
    scopes: ['https://www.googleapis.com/auth/drive.readonly'],
  })
  const client = await auth.getClient()
  const { token } = await client.getAccessToken()
  if (!token) {
    throw new Error('Failed to obtain Google Drive OAuth access token.')
  }
  return token
}

async function fetchWithRetry(url, headers, retries = 3) {
  let lastErr
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { headers })
      if (res.ok) return res
      if (res.status === 429 || res.status >= 500) {
        const delayMs = 500 * Math.pow(2, attempt - 1)
        await new Promise((r) => setTimeout(r, delayMs))
        lastErr = new Error(`Drive API HTTP ${res.status}: ${await res.text()}`)
        continue
      }
      throw new Error(`Drive API HTTP ${res.status}: ${await res.text()}`)
    } catch (err) {
      lastErr = err
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 500 * Math.pow(2, attempt - 1)))
      }
    }
  }
  throw lastErr
}

async function listFolderChildren(folderId, token) {
  const items = []
  let pageToken = null
  const q = `'${folderId.replace(/'/g, "\\'")}' in parents and trashed = false`
  const fields =
    'nextPageToken,files(id,name,mimeType,md5Checksum,modifiedTime,createdTime,size,imageMediaMetadata(time))'

  do {
    const params = new URLSearchParams({
      q,
      fields,
      pageSize: '1000',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    })
    if (pageToken) params.set('pageToken', pageToken)

    const res = await fetchWithRetry(`${DRIVE_API}?${params.toString()}`, {
      Authorization: `Bearer ${token}`,
    })
    const data = await res.json()
    if (Array.isArray(data.files)) {
      items.push(...data.files)
    }
    pageToken = data.nextPageToken || null
  } while (pageToken)

  return items
}

async function collectDriveInventory(rootFolderId, token) {
  const rootChildren = await listFolderChildren(rootFolderId, token)
  const files = []
  const albumFolderTitles = {}
  const usedRelPaths = new Set()

  function allocateRelPath(dirRel, filename, fileId) {
    const safeName = sanitizeSegment(filename)
    let candidate = dirRel ? `${dirRel}/${safeName}` : safeName
    if (!usedRelPaths.has(candidate)) {
      usedRelPaths.add(candidate)
      return candidate
    }
    const ext = path.extname(safeName)
    const base = safeName.slice(0, safeName.length - ext.length)
    const shortId = fileId.slice(0, 6)
    candidate = dirRel ? `${dirRel}/${base}--${shortId}${ext}` : `${base}--${shortId}${ext}`
    let n = 2
    while (usedRelPaths.has(candidate)) {
      candidate = dirRel
        ? `${dirRel}/${base}--${shortId}-${n++}${ext}`
        : `${base}--${shortId}-${n++}${ext}`
    }
    usedRelPaths.add(candidate)
    return candidate
  }

  // Optional top-level _ambient.mp3
  for (const child of rootChildren) {
    if (child.mimeType !== FOLDER_MIME && child.name === '_ambient.mp3') {
      const relPath = allocateRelPath('', '_ambient.mp3', child.id)
      files.push({
        id: child.id,
        name: child.name,
        relPath,
        albumTitle: null,
        md5Checksum: child.md5Checksum || null,
        modifiedTime: child.modifiedTime || null,
        createdTime: child.createdTime || null,
        imageMediaMetadataTime: child.imageMediaMetadata?.time || null,
        size: child.size ? Number(child.size) : null,
      })
      break
    }
  }

  // Top-level album folders (ignore names starting with _ or .)
  const albumFolders = rootChildren
    .filter(
      (c) =>
        c.mimeType === FOLDER_MIME &&
        !c.name.startsWith('_') &&
        !c.name.startsWith('.')
    )
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))

  const usedAlbumDirs = new Set()
  for (const folder of albumFolders) {
    let safeAlbumDir = sanitizeSegment(folder.name)
    if (usedAlbumDirs.has(safeAlbumDir)) {
      safeAlbumDir = `${safeAlbumDir}--${folder.id.slice(0, 6)}`
    }
    usedAlbumDirs.add(safeAlbumDir)
    albumFolderTitles[safeAlbumDir] = folder.name

    async function walkAlbum(folderId, relPrefix) {
      const children = await listFolderChildren(folderId, token)
      children.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))

      for (const item of children) {
        if (item.name.startsWith('_') || item.name.startsWith('.')) continue
        if (item.mimeType === FOLDER_MIME) {
          const nextPrefix = `${relPrefix}/${sanitizeSegment(item.name)}`
          await walkAlbum(item.id, nextPrefix)
        } else if (
          !item.mimeType.startsWith('application/vnd.google-apps.') &&
          isSupportedMedia(item.name)
        ) {
          const relPath = allocateRelPath(relPrefix, item.name, item.id)
          files.push({
            id: item.id,
            name: item.name,
            relPath,
            albumTitle: folder.name,
            md5Checksum: item.md5Checksum || null,
            modifiedTime: item.modifiedTime || null,
            createdTime: item.createdTime || null,
            imageMediaMetadataTime: item.imageMediaMetadata?.time || null,
            size: item.size ? Number(item.size) : null,
          })
        }
      }
    }

    await walkAlbum(folder.id, safeAlbumDir)
  }

  return { files, albumFolderTitles }
}

function computeFingerprint(files, albumFolderTitles) {
  const lines = files
    .map((f) => {
      const version = f.md5Checksum || f.modifiedTime || ''
      return `${f.id}|${version}|${f.relPath}|${f.albumTitle ?? ''}`
    })
    .sort()

  const folderLines = Object.entries(albumFolderTitles)
    .map(([dir, title]) => `album:${dir}=${title}`)
    .sort()

  return crypto
    .createHash('sha256')
    .update([...folderLines, ...lines].join('\n'))
    .digest('hex')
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

async function downloadFile(fileId, destPath, token) {
  await fsp.mkdir(path.dirname(destPath), { recursive: true })
  const tmpPath = `${destPath}.tmp-${process.pid}`
  const url = `${DRIVE_API}/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`
  const res = await fetchWithRetry(url, { Authorization: `Bearer ${token}` })
  if (!res.body) {
    throw new Error(`Empty response body when downloading Drive file ${fileId}`)
  }
  try {
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmpPath))
    await fsp.rename(tmpPath, destPath)
  } catch (err) {
    await fsp.rm(tmpPath, { force: true }).catch(() => {})
    throw err
  }
}

async function pruneStaleFiles(validRelPaths) {
  if (!fs.existsSync(FILES_DIR)) return 0
  let removed = 0

  async function walk(dir) {
    const entries = await fsp.readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      const rel = path.relative(FILES_DIR, full).split(path.sep).join('/')
      if (entry.isDirectory()) {
        await walk(full)
        const remaining = await fsp.readdir(full)
        if (remaining.length === 0) {
          await fsp.rmdir(full)
        }
      } else if (!validRelPaths.has(rel)) {
        await fsp.rm(full, { force: true })
        removed++
      }
    }
  }

  await walk(FILES_DIR)
  return removed
}

function writeGithubOutput(key, value) {
  const outFile = process.env.GITHUB_OUTPUT
  if (!outFile) return
  fs.appendFileSync(outFile, `${key}=${value}\n`)
}

async function main() {
  const args = new Set(process.argv.slice(2))
  const ifConfigured = args.has('--if-configured')
  const fingerprintOnly = args.has('--fingerprint')

  const saKey = process.env.GDRIVE_SA_KEY?.trim() || ''
  const folderId = process.env.GDRIVE_FOLDER_ID?.trim() || ''

  if (ifConfigured && process.env.PHOTOS_DIR) {
    console.log(`PHOTOS_DIR is set (${process.env.PHOTOS_DIR}); skipping Google Drive sync.`)
    return
  }

  if (!saKey || !folderId) {
    if (ifConfigured) {
      console.log('Google Drive secrets not set; build will use local PHOTOS_DIR / fixtures/photos.')
      return
    }
    if (fingerprintOnly) {
      console.log('Google Drive secrets not set; skipping fingerprint check.')
      writeGithubOutput('configured', 'false')
      writeGithubOutput('changed', 'false')
      writeGithubOutput('fingerprint', '')
      return
    }
    throw new Error('Missing GDRIVE_SA_KEY or GDRIVE_FOLDER_ID environment variables.')
  }

  const started = Date.now()
  const token = await getAccessToken(saKey)
  const { files, albumFolderTitles } = await collectDriveInventory(folderId, token)
  const fingerprint = computeFingerprint(files, albumFolderTitles)

  const prevFingerprint = fs.existsSync(FINGERPRINT_PATH)
    ? (await fsp.readFile(FINGERPRINT_PATH, 'utf8')).trim()
    : ''
  const changed = fingerprint !== prevFingerprint

  if (fingerprintOnly) {
    console.log(
      `Drive inventory: ${Object.keys(albumFolderTitles).length} album(s), ${files.length} file(s)`
    )
    console.log(`Fingerprint: ${fingerprint} (${changed ? 'changed' : 'unchanged'})`)
    writeGithubOutput('configured', 'true')
    writeGithubOutput('fingerprint', fingerprint)
    writeGithubOutput('changed', changed ? 'true' : 'false')
    return
  }

  await fsp.mkdir(FILES_DIR, { recursive: true })

  let prevMeta = { files: {} }
  if (fs.existsSync(META_PATH)) {
    try {
      prevMeta = JSON.parse(await fsp.readFile(META_PATH, 'utf8'))
    } catch {
      prevMeta = { files: {} }
    }
  }

  const prevByRel = prevMeta.files || {}
  const prevById = new Map()
  for (const [rel, entry] of Object.entries(prevByRel)) {
    if (entry?.id) prevById.set(entry.id, { ...entry, relPath: rel })
  }

  let downloaded = 0
  let cached = 0
  let moved = 0

  await mapConcurrent(files, CONCURRENCY, async (file) => {
    const destPath = path.join(FILES_DIR, ...file.relPath.split('/'))
    const prev = prevByRel[file.relPath]
    const sameVersion = (a, b) =>
      a &&
      a.id === b.id &&
      (b.md5Checksum ? a.md5Checksum === b.md5Checksum : a.modifiedTime === b.modifiedTime)

    if (sameVersion(prev, file) && fs.existsSync(destPath)) {
      cached++
      return
    }

    // Check if the same Drive file was moved/renamed locally
    const prevElsewhere = prevById.get(file.id)
    if (prevElsewhere && sameVersion(prevElsewhere, file)) {
      const oldPath = path.join(FILES_DIR, ...prevElsewhere.relPath.split('/'))
      if (fs.existsSync(oldPath) && oldPath !== destPath) {
        await fsp.mkdir(path.dirname(destPath), { recursive: true })
        await fsp.copyFile(oldPath, destPath)
        moved++
        return
      }
    }

    await downloadFile(file.id, destPath, token)
    downloaded++
  })

  const validRelPaths = new Set(files.map((f) => f.relPath))
  const removed = await pruneStaleFiles(validRelPaths)

  const filesMap = {}
  for (const file of files) {
    filesMap[file.relPath] = {
      id: file.id,
      name: file.name,
      md5Checksum: file.md5Checksum,
      modifiedTime: file.modifiedTime,
      createdTime: file.createdTime,
      imageMediaMetadataTime: file.imageMediaMetadataTime,
    }
  }

  await fsp.writeFile(
    META_PATH,
    JSON.stringify(
      {
        fingerprint,
        syncedAt: new Date().toISOString(),
        albumFolderTitles,
        files: filesMap,
      },
      null,
      2
    )
  )
  await fsp.writeFile(FINGERPRINT_PATH, `${fingerprint}\n`)

  const elapsed = ((Date.now() - started) / 1000).toFixed(2)
  console.log(
    `Synced Google Drive (${Object.keys(albumFolderTitles).length} album(s), ${files.length} file(s)): ` +
      `${downloaded} downloaded, ${cached} cached, ${moved} moved, ${removed} removed in ${elapsed}s`
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
