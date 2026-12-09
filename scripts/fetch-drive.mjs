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
const PUBLIC_FOLDER_VIEW = 'https://drive.google.com/embeddedfolderview'
const PUBLIC_DOWNLOAD_BASE = 'https://drive.usercontent.google.com/download'
const PUBLIC_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (compatible; teenam-photos/1.0)',
  'Accept-Language': 'en-US,en;q=0.9',
}
const FOLDER_MIME = 'application/vnd.google-apps.folder'
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif', '.avif'])
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm'])
const AUDIO_EXTS = new Set(['.mp3', '.m4a', '.wav'])
const CONCURRENCY = 4

const NAMED_HTML_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

function decodeHtmlEntities(str) {
  return str.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, entity) => {
    if (entity[0] === '#') {
      const code =
        entity[1] === 'x' || entity[1] === 'X'
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10)
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code)
      }
      return match
    }
    const named = NAMED_HTML_ENTITIES[entity.toLowerCase()]
    return named !== undefined ? named : match
  })
}

function isSupportedMedia(filename) {
  const ext = path.extname(filename).toLowerCase()
  return IMAGE_EXTS.has(ext) || VIDEO_EXTS.has(ext) || AUDIO_EXTS.has(ext)
}

function sanitizeSegment(name) {
  return name.replace(/[/\0]/g, '-')
}

function isIgnoredName(name, allowUnderscore = false) {
  if (name.startsWith('.')) return true
  if (name.startsWith('_') && !allowUnderscore) return true
  return false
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
      const res = await fetch(url, { headers, redirect: 'follow' })
      if (res.ok) return res
      if (res.status === 429 || res.status >= 500) {
        const delayMs = 500 * Math.pow(2, attempt - 1)
        await new Promise((r) => setTimeout(r, delayMs))
        lastErr = new Error(`Drive HTTP ${res.status}: ${await res.text()}`)
        continue
      }
      throw new Error(`Drive HTTP ${res.status}: ${await res.text()}`)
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

function parseEmbeddedFolderHtml(html) {
  const entries = []
  const chunks = html.split(
    /(?=<div\b[^>]*\bclass="(?:[^"]*\s)?flip-entry(?:\s[^"]*)?")/i
  )

  for (let i = 1; i < chunks.length; i++) {
    const chunk = chunks[i]

    let id = null
    let isFolder = false

    const folderMatch = chunk.match(
      /href="[^"]*\/folders\/([A-Za-z0-9_-]+)(?:[/?#"]|$)/i
    )
    if (folderMatch) {
      id = folderMatch[1]
      isFolder = true
    } else {
      const fileMatch = chunk.match(
        /href="[^"]*\/file\/d\/([A-Za-z0-9_-]+)(?:[/?#"]|$)/i
      )
      if (fileMatch) {
        id = fileMatch[1]
        isFolder = false
      }
    }
    if (!id) continue

    const titleMatch = chunk.match(
      /class="(?:[^"]*\s)?flip-entry-title(?:\s[^"]*)?"[^>]*>([\s\S]*?)<\/div>/i
    )
    if (!titleMatch) continue
    const name = decodeHtmlEntities(titleMatch[1].replace(/<[^>]*>/g, ''))
    if (!name) continue

    let modifiedText = ''
    const modMatch = chunk.match(
      /class="(?:[^"]*\s)?flip-entry-last-modified(?:\s[^"]*)?"[^>]*>(?:\s*<div[^>]*>)?([\s\S]*?)<\/div>/i
    )
    if (modMatch) {
      modifiedText = decodeHtmlEntities(modMatch[1].replace(/<[^>]*>/g, ''))
        .replace(/[\u00a0\u202f\s]+/g, ' ')
        .trim()
    }

    entries.push({ id, name, isFolder, modifiedText })
  }

  return entries
}

async function listPublicFolderChildren(folderId) {
  const url = `${PUBLIC_FOLDER_VIEW}?id=${encodeURIComponent(folderId)}`
  const res = await fetchWithRetry(url, PUBLIC_HEADERS)
  if (res.url && res.url.includes('accounts.google.com')) {
    throw new Error(
      `Public Drive folder ${folderId} redirected to Google sign-in. Ensure the folder is shared as "Anyone with the link can view".`
    )
  }
  const html = await res.text()
  if (!html.includes('flip-contents') && !html.includes('flip-entries')) {
    throw new Error(
      `Unexpected HTML from embeddedfolderview for folder ${folderId}. Ensure the folder exists and is shared as "Anyone with the link can view".`
    )
  }
  return parseEmbeddedFolderHtml(html)
}

function createRelPathAllocator() {
  const usedRelPaths = new Set()
  return function allocateRelPath(dirRel, filename, fileId) {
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
}

async function collectDriveInventory(rootFolderId, token, { allowUnderscore = false } = {}) {
  const rootChildren = await listFolderChildren(rootFolderId, token)
  const files = []
  const albumFolderTitles = {}
  const allocateRelPath = createRelPathAllocator()
  const visitedFolders = new Set([rootFolderId])

  // Optional top-level _ambient.mp3
  for (const child of rootChildren) {
    if (child.mimeType !== FOLDER_MIME && child.name === '_ambient.mp3') {
      const relPath = allocateRelPath('', '_ambient.mp3', child.id)
      files.push({
        id: child.id,
        name: child.name,
        folderPath: '',
        relPath,
        albumTitle: null,
        md5Checksum: child.md5Checksum || null,
        modifiedTime: child.modifiedTime || null,
        createdTime: child.createdTime || null,
        imageMediaMetadataTime: child.imageMediaMetadata?.time || null,
        modifiedText: null,
        size: child.size ? Number(child.size) : null,
      })
      break
    }
  }

  // Top-level album folders (ignore names starting with _ or .)
  const albumFolders = rootChildren
    .filter((c) => c.mimeType === FOLDER_MIME && !isIgnoredName(c.name, allowUnderscore))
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
      if (visitedFolders.has(folderId)) return
      visitedFolders.add(folderId)

      const children = await listFolderChildren(folderId, token)
      children.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))

      for (const item of children) {
        if (isIgnoredName(item.name, allowUnderscore)) continue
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
            folderPath: relPrefix,
            relPath,
            albumTitle: folder.name,
            md5Checksum: item.md5Checksum || null,
            modifiedTime: item.modifiedTime || null,
            createdTime: item.createdTime || null,
            imageMediaMetadataTime: item.imageMediaMetadata?.time || null,
            modifiedText: null,
            size: item.size ? Number(item.size) : null,
          })
        }
      }
    }

    await walkAlbum(folder.id, safeAlbumDir)
  }

  return { files, albumFolderTitles }
}

async function collectPublicDriveInventory(rootFolderId, { allowUnderscore = false } = {}) {
  const rootChildren = await listPublicFolderChildren(rootFolderId)
  const files = []
  const albumFolderTitles = {}
  const allocateRelPath = createRelPathAllocator()
  const visitedFolders = new Set([rootFolderId])

  // Optional top-level _ambient.mp3
  for (const child of rootChildren) {
    if (!child.isFolder && child.name === '_ambient.mp3') {
      const relPath = allocateRelPath('', '_ambient.mp3', child.id)
      files.push({
        id: child.id,
        name: child.name,
        folderPath: '',
        relPath,
        albumTitle: null,
        md5Checksum: null,
        modifiedTime: null,
        createdTime: null,
        imageMediaMetadataTime: null,
        modifiedText: child.modifiedText || '',
        size: null,
      })
      break
    }
  }

  // Top-level album folders (ignore names starting with _ or .)
  const albumFolders = rootChildren
    .filter((c) => c.isFolder && !isIgnoredName(c.name, allowUnderscore))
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
      if (visitedFolders.has(folderId)) return
      visitedFolders.add(folderId)

      const children = await listPublicFolderChildren(folderId)
      children.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))

      for (const item of children) {
        if (isIgnoredName(item.name, allowUnderscore)) continue
        if (item.isFolder) {
          const nextPrefix = `${relPrefix}/${sanitizeSegment(item.name)}`
          await walkAlbum(item.id, nextPrefix)
        } else if (isSupportedMedia(item.name)) {
          const relPath = allocateRelPath(relPrefix, item.name, item.id)
          files.push({
            id: item.id,
            name: item.name,
            folderPath: relPrefix,
            relPath,
            albumTitle: folder.name,
            md5Checksum: null,
            modifiedTime: null,
            createdTime: null,
            imageMediaMetadataTime: null,
            modifiedText: item.modifiedText || '',
            size: null,
          })
        }
      }
    }

    await walkAlbum(folder.id, safeAlbumDir)
  }

  return { files, albumFolderTitles }
}

function computeFingerprint(files, albumFolderTitles, mode) {
  if (mode === 'public') {
    const lines = files
      .map((f) => `${f.folderPath ?? ''}|${f.id}|${f.name}|${f.modifiedText ?? ''}`)
      .sort()
    return crypto.createHash('sha256').update(lines.join('\n')).digest('hex')
  }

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

async function downloadServiceAccountFile(fileId, destPath, token) {
  await fsp.mkdir(path.dirname(destPath), { recursive: true })
  const tmpPath = `${destPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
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

async function downloadPublicFile(fileId, destPath, label) {
  await fsp.mkdir(path.dirname(destPath), { recursive: true })
  const url = `${PUBLIC_DOWNLOAD_BASE}?id=${encodeURIComponent(fileId)}&export=download&confirm=t`

  let lastErr
  for (let attempt = 1; attempt <= 2; attempt++) {
    const tmpPath = `${destPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
    try {
      const res = await fetch(url, { headers: PUBLIC_HEADERS, redirect: 'follow' })
      if (!res.ok) {
        const snippet = (await res.text().catch(() => '')).slice(0, 200)
        throw new Error(`HTTP ${res.status}${snippet ? `: ${snippet}` : ''}`)
      }

      const contentType = (res.headers.get('content-type') || '').toLowerCase()
      if (contentType.includes('text/html')) {
        await res.body?.cancel().catch(() => {})
        throw new Error(
          `Received text/html instead of media bytes (quota or virus-scan page) for ${label} (id=${fileId})`
        )
      }

      if (!res.body) {
        throw new Error(`Empty response body for ${label} (id=${fileId})`)
      }

      await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmpPath))
      await fsp.rename(tmpPath, destPath)
      return
    } catch (err) {
      await fsp.rm(tmpPath, { force: true }).catch(() => {})
      lastErr = err
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 1000))
      }
    }
  }

  throw lastErr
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
  const allowUnderscore = process.env.GDRIVE_ALLOW_UNDERSCORE === '1'

  if (ifConfigured && process.env.PHOTOS_DIR) {
    console.log(`PHOTOS_DIR is set (${process.env.PHOTOS_DIR}); skipping Google Drive sync.`)
    return
  }

  if (!folderId) {
    if (ifConfigured) {
      console.log('GDRIVE_FOLDER_ID not set; build will use starter albums.')
      return
    }
    if (fingerprintOnly) {
      console.log('GDRIVE_FOLDER_ID not set; skipping fingerprint check.')
      writeGithubOutput('configured', 'false')
      writeGithubOutput('mode', '')
      writeGithubOutput('changed', 'false')
      writeGithubOutput('fingerprint', '')
      return
    }
    throw new Error('Missing GDRIVE_FOLDER_ID environment variable.')
  }

  const mode = saKey ? 'service-account' : 'public'
  console.log(`Google Drive mode: ${mode}`)

  const started = Date.now()
  let token = null
  let files
  let albumFolderTitles

  if (mode === 'service-account') {
    token = await getAccessToken(saKey)
    ;({ files, albumFolderTitles } = await collectDriveInventory(folderId, token, {
      allowUnderscore,
    }))
  } else {
    ;({ files, albumFolderTitles } = await collectPublicDriveInventory(folderId, {
      allowUnderscore,
    }))
  }

  const fingerprint = computeFingerprint(files, albumFolderTitles, mode)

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
    writeGithubOutput('mode', mode)
    writeGithubOutput('fingerprint', fingerprint)
    writeGithubOutput('changed', changed ? 'true' : 'false')
    return
  }

  writeGithubOutput('configured', 'true')
  writeGithubOutput('mode', mode)

  await fsp.mkdir(FILES_DIR, { recursive: true })

  let prevMeta = { files: {}, firstSeenById: {} }
  if (fs.existsSync(META_PATH)) {
    try {
      prevMeta = JSON.parse(await fsp.readFile(META_PATH, 'utf8'))
    } catch {
      prevMeta = { files: {}, firstSeenById: {} }
    }
  }

  const prevByRel = prevMeta.files || {}
  const prevById = new Map()
  const firstSeenById = { ...(prevMeta.firstSeenById || {}) }
  for (const [rel, entry] of Object.entries(prevByRel)) {
    if (entry?.id) {
      prevById.set(entry.id, { ...entry, relPath: rel })
      if (entry.firstSeen && !firstSeenById[entry.id]) {
        firstSeenById[entry.id] = entry.firstSeen
      }
    }
  }

  let downloaded = 0
  let cached = 0
  let moved = 0
  let failed = 0
  const failedRelPaths = new Set()

  const sameVersion = (a, b) => {
    if (!a || a.id !== b.id) return false
    if (mode === 'public') return true
    return b.md5Checksum ? a.md5Checksum === b.md5Checksum : a.modifiedTime === b.modifiedTime
  }

  await mapConcurrent(files, CONCURRENCY, async (file) => {
    const destPath = path.join(FILES_DIR, ...file.relPath.split('/'))
    const prev = prevByRel[file.relPath]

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

    if (mode === 'service-account') {
      await downloadServiceAccountFile(file.id, destPath, token)
      downloaded++
      return
    }

    try {
      await downloadPublicFile(file.id, destPath, file.relPath)
      downloaded++
    } catch (err) {
      failed++
      failedRelPaths.add(file.relPath)
      console.error(`Failed to download "${file.relPath}" (id=${file.id}): ${err.message}`)
    }
  })

  const syncedAt = new Date().toISOString()
  const activeFirstSeenById = {}
  const filesMap = {}

  for (const file of files) {
    const firstSeen = firstSeenById[file.id] || syncedAt
    activeFirstSeenById[file.id] = firstSeen
    if (failedRelPaths.has(file.relPath)) continue
    filesMap[file.relPath] = {
      id: file.id,
      name: file.name,
      folderPath: file.folderPath ?? '',
      md5Checksum: file.md5Checksum,
      modifiedTime: file.modifiedTime,
      createdTime: file.createdTime,
      imageMediaMetadataTime: file.imageMediaMetadataTime,
      modifiedText: file.modifiedText || null,
      firstSeen,
    }
  }

  const validRelPaths = new Set(Object.keys(filesMap))
  const removed = await pruneStaleFiles(validRelPaths)

  await fsp.writeFile(
    META_PATH,
    JSON.stringify(
      {
        mode,
        fingerprint: failed === 0 ? fingerprint : null,
        syncedAt,
        albumFolderTitles,
        firstSeenById: activeFirstSeenById,
        files: filesMap,
      },
      null,
      2
    )
  )

  if (failed === 0) {
    await fsp.writeFile(FINGERPRINT_PATH, `${fingerprint}\n`)
  } else {
    console.warn(
      `Skipped updating fingerprint.txt because ${failed} file(s) failed to download; next run will retry.`
    )
  }

  const elapsed = ((Date.now() - started) / 1000).toFixed(2)
  console.log(
    `Synced Google Drive [${mode}] (${Object.keys(albumFolderTitles).length} album(s), ${files.length} file(s)): ` +
      `${downloaded} downloaded, ${cached} cached, ${moved} moved, ${removed} removed` +
      (failed > 0 ? `, ${failed} failed` : '') +
      ` in ${elapsed}s`
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
