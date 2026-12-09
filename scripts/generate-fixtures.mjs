#!/usr/bin/env node
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import sharp from 'sharp'

const REPO_ROOT = process.cwd()
const FIXTURES_DIR = path.resolve(REPO_ROOT, 'fixtures', 'photos')
const MARKER_PATH = path.join(FIXTURES_DIR, '.fixtures-v1')

function hasCmd(cmd) {
  const res = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], {
    stdio: 'ignore',
  })
  return res.status === 0
}

/**
 * Inject a minimal APP1 EXIF segment containing DateTimeOriginal + GPSInfo (so we can verify both
 * EXIF date extraction and EXIF/GPS stripping in build outputs) into a JPEG buffer.
 */
function injectExifDateAndGps(jpegBuf, exifDateStr) {
  if (jpegBuf[0] !== 0xff || jpegBuf[1] !== 0xd8) {
    throw new Error('Expected JPEG SOI marker')
  }

  // Little-endian TIFF header + IFD0 (ExifIFDPointer + GPSInfoIFDPointer) + ExifIFD (DateTimeOriginal) + GPSIFD
  const dateBytes = Buffer.from(`${exifDateStr}\0`, 'ascii') // 20 bytes
  const headerLen = 8
  const ifd0Offset = headerLen // 8
  const ifd0Len = 2 + 2 * 12 + 4 // 30 -> ends at 38
  const exifIfdOffset = ifd0Offset + ifd0Len // 38
  const exifIfdLen = 2 + 1 * 12 + 4 // 18 -> ends at 56
  const gpsIfdOffset = exifIfdOffset + exifIfdLen // 56
  const gpsIfdLen = 2 + 2 * 12 + 4 // 30 -> ends at 86
  const dateValueOffset = gpsIfdOffset + gpsIfdLen // 86
  const totalTiffLen = dateValueOffset + dateBytes.length // 106

  const tiff = Buffer.alloc(totalTiffLen)
  // TIFF header: 'II', 42, offset to IFD0 = 8
  tiff.write('II', 0, 'ascii')
  tiff.writeUInt16LE(42, 2)
  tiff.writeUInt32LE(ifd0Offset, 4)

  // IFD0: 2 entries
  let p = ifd0Offset
  tiff.writeUInt16LE(2, p); p += 2
  // Tag 0x8769 ExifIFDPointer (LONG, count 1)
  tiff.writeUInt16LE(0x8769, p); p += 2
  tiff.writeUInt16LE(4, p); p += 2
  tiff.writeUInt32LE(1, p); p += 4
  tiff.writeUInt32LE(exifIfdOffset, p); p += 4
  // Tag 0x8825 GPSInfoIFDPointer (LONG, count 1)
  tiff.writeUInt16LE(0x8825, p); p += 2
  tiff.writeUInt16LE(4, p); p += 2
  tiff.writeUInt32LE(1, p); p += 4
  tiff.writeUInt32LE(gpsIfdOffset, p); p += 4
  // Next IFD offset = 0
  tiff.writeUInt32LE(0, p); p += 4

  // ExifIFD: 1 entry
  p = exifIfdOffset
  tiff.writeUInt16LE(1, p); p += 2
  // Tag 0x9003 DateTimeOriginal (ASCII, count 20)
  tiff.writeUInt16LE(0x9003, p); p += 2
  tiff.writeUInt16LE(2, p); p += 2
  tiff.writeUInt32LE(dateBytes.length, p); p += 4
  tiff.writeUInt32LE(dateValueOffset, p); p += 4
  tiff.writeUInt32LE(0, p); p += 4

  // GPSIFD: 2 entries (GPSLatitudeRef='N', GPSLongitudeRef='E')
  p = gpsIfdOffset
  tiff.writeUInt16LE(2, p); p += 2
  tiff.writeUInt16LE(0x0001, p); p += 2
  tiff.writeUInt16LE(2, p); p += 2
  tiff.writeUInt32LE(2, p); p += 4
  tiff.write('N\0\0\0', p, 'ascii'); p += 4

  tiff.writeUInt16LE(0x0003, p); p += 2
  tiff.writeUInt16LE(2, p); p += 2
  tiff.writeUInt32LE(2, p); p += 4
  tiff.write('E\0\0\0', p, 'ascii'); p += 4
  tiff.writeUInt32LE(0, p); p += 4

  // DateTimeOriginal value
  dateBytes.copy(tiff, dateValueOffset)

  const exifPrefix = Buffer.from('Exif\0\0', 'ascii')
  const payload = Buffer.concat([exifPrefix, tiff])
  const app1Header = Buffer.alloc(4)
  app1Header[0] = 0xff
  app1Header[1] = 0xe1
  app1Header.writeUInt16BE(payload.length + 2, 2)

  return Buffer.concat([jpegBuf.subarray(0, 2), app1Header, payload, jpegBuf.subarray(2)])
}

function makeSceneSvg(width, height, palette, seed) {
  const [c1, c2, c3, accent] = palette
  const cx1 = Math.round(width * (0.22 + ((seed * 17) % 50) / 100))
  const cy1 = Math.round(height * (0.24 + ((seed * 23) % 45) / 100))
  const r1 = Math.round(Math.min(width, height) * 0.42)
  const cx2 = Math.round(width * (0.72 - ((seed * 13) % 40) / 100))
  const cy2 = Math.round(height * (0.68 - ((seed * 19) % 35) / 100))
  const r2 = Math.round(Math.min(width, height) * 0.5)
  const horizon = Math.round(height * (0.56 + ((seed * 7) % 18) / 100))

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0.2" y2="1">
      <stop offset="0%" stop-color="${c1}"/>
      <stop offset="55%" stop-color="${c2}"/>
      <stop offset="100%" stop-color="${c3}"/>
    </linearGradient>
    <radialGradient id="orb1" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="${accent}" stop-opacity="0.88"/>
      <stop offset="55%" stop-color="${accent}" stop-opacity="0.24"/>
      <stop offset="100%" stop-color="${accent}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="orb2" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="${c2}" stop-opacity="0.72"/>
      <stop offset="100%" stop-color="${c3}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="url(#sky)"/>
  <circle cx="${cx1}" cy="${cy1}" r="${r1}" fill="url(#orb1)"/>
  <circle cx="${cx2}" cy="${cy2}" r="${r2}" fill="url(#orb2)"/>
  <path d="M0 ${horizon} Q ${Math.round(width * 0.35)} ${horizon - Math.round(height * 0.08)} ${Math.round(width * 0.65)} ${horizon + Math.round(height * 0.03)} T ${width} ${horizon - Math.round(height * 0.04)} L ${width} ${height} L 0 ${height} Z" fill="${c3}" fill-opacity="0.62"/>
  <circle cx="${Math.round(width * 0.5)}" cy="${Math.round(height * 0.38)}" r="${Math.round(Math.min(width, height) * 0.04)}" fill="${accent}" fill-opacity="0.92"/>
</svg>`
}

const FIXTURE_SPECS = [
  // Album 1: Kyoto Nights (11 images + 1 silent mp4)
  {
    album: 'Kyoto Nights',
    name: 'lantern-alley-exif.jpg',
    width: 1600,
    height: 2000,
    palette: ['#181026', '#4c1f3b', '#120a1c', '#f59e42'],
    format: 'exif-jpg',
    exifDate: '2026:11:18 21:14:00',
    mtime: '2026-01-01T00:00:00Z', // Intentionally old mtime so EXIF date wins sorting
  },
  {
    album: 'Kyoto Nights',
    name: 'kamo-river-panorama.jpg',
    width: 2400,
    height: 800, // 3:1 panorama
    palette: ['#0c1a36', '#1e3a66', '#080e1f', '#73c6ff'],
    format: 'jpg',
    mtime: '2026-11-16T20:10:00Z',
  },
  {
    album: 'Kyoto Nights',
    name: 'bamboo-dusk.heic',
    width: 1440,
    height: 1920,
    palette: ['#091d1c', '#184e43', '#071110', '#6ce8b2'],
    format: 'heic',
    mtime: '2026-11-15T18:40:00Z',
  },
  {
    album: 'Kyoto Nights',
    name: 'torii-rain.jpg',
    width: 1800,
    height: 1200,
    palette: ['#220c14', '#6b1d2f', '#10070c', '#ff5b69'],
    format: 'jpg',
    mtime: '2026-11-14T22:05:00Z',
  },
  {
    album: 'Kyoto Nights',
    name: 'gion-blue-hour.png',
    width: 1200,
    height: 1600,
    palette: ['#10132e', '#2d3575', '#090b1c', '#98a7ff'],
    format: 'png',
    mtime: '2026-11-13T19:15:00Z',
  },
  {
    album: 'Kyoto Nights',
    name: 'tea-house-window.jpg',
    width: 1600,
    height: 1067,
    palette: ['#21150c', '#633c1b', '#120b06', '#ffcb77'],
    format: 'jpg',
    mtime: '2026-11-12T20:45:00Z',
  },
  {
    album: 'Kyoto Nights',
    name: 'shrine-steps.jpg',
    width: 1200,
    height: 1800,
    palette: ['#1e112b', '#52296e', '#0e0817', '#d88cff'],
    format: 'jpg',
    mtime: '2026-11-11T21:30:00Z',
  },
  {
    album: 'Kyoto Nights',
    name: 'cedar-mist.webp',
    width: 1800,
    height: 1350,
    palette: ['#0f1c24', '#26495c', '#091117', '#89d4e8'],
    format: 'webp',
    mtime: '2026-11-10T06:20:00Z',
  },
  {
    album: 'Kyoto Nights',
    name: 'pagoda-moon.jpg',
    width: 1200,
    height: 1200,
    palette: ['#141624', '#393e61', '#0a0b14', '#e8e0b5'],
    format: 'jpg',
    mtime: '2026-11-09T23:00:00Z',
  },
  {
    album: 'Kyoto Nights',
    name: 'maple-lantern.jpg',
    width: 1600,
    height: 1120,
    palette: ['#29100e', '#7d2a1c', '#140807', '#ff8c42'],
    format: 'jpg',
    mtime: '2026-11-08T18:55:00Z',
  },
  {
    album: 'Kyoto Nights',
    name: 'midnight-alley.jpg',
    width: 1200,
    height: 1680,
    palette: ['#0b1626', '#1c3e5e', '#060c17', '#5de2e7'],
    format: 'jpg',
    mtime: '2026-11-07T23:40:00Z',
  },

  // Album 2: Pacific Coast (9 images)
  {
    album: 'Pacific Coast',
    name: 'big-sur-sunset.jpg',
    width: 1920,
    height: 1280,
    palette: ['#24142b', '#873d48', '#140b1a', '#ff9b6a'],
    format: 'jpg',
    mtime: '2026-10-28T17:45:00Z',
  },
  {
    album: 'Pacific Coast',
    name: 'sea-stack-fog.jpg',
    width: 1280,
    height: 1700,
    palette: ['#131b26', '#334d66', '#0b1017', '#a7c7e7'],
    format: 'jpg',
    mtime: '2026-10-27T07:15:00Z',
  },
  {
    album: 'Pacific Coast',
    name: 'tidepool-emerald.png',
    width: 1600,
    height: 1200,
    palette: ['#091e24', '#165a63', '#061114', '#4ee2c0'],
    format: 'png',
    mtime: '2026-10-26T15:30:00Z',
  },
  {
    album: 'Pacific Coast',
    name: 'headland-wind.jpg',
    width: 1400,
    height: 1960,
    palette: ['#1f1c14', '#63532d', '#110f0a', '#ebd282'],
    format: 'jpg',
    mtime: '2026-10-25T16:10:00Z',
  },
  {
    album: 'Pacific Coast',
    name: 'twilight-surf.jpg',
    width: 1800,
    height: 1100,
    palette: ['#0f142e', '#2f3d82', '#080b1a', '#8c9eff'],
    format: 'jpg',
    mtime: '2026-10-24T18:35:00Z',
  },
  {
    album: 'Pacific Coast',
    name: 'rose-horizon.jpg',
    width: 1200,
    height: 1500,
    palette: ['#261423', '#7a3560', '#140a12', '#f79ad3'],
    format: 'jpg',
    mtime: '2026-10-23T18:05:00Z',
  },
  {
    album: 'Pacific Coast',
    name: 'redwood-canopy.jpg',
    width: 1350,
    height: 1800,
    palette: ['#0d1c12', '#265232', '#070f09', '#8de092'],
    format: 'jpg',
    mtime: '2026-10-22T11:20:00Z',
  },
  {
    album: 'Pacific Coast',
    name: 'lighthouse-dusk.jpg',
    width: 1700,
    height: 1133,
    palette: ['#131829', '#384673', '#0a0d17', '#ffd685'],
    format: 'jpg',
    mtime: '2026-10-21T19:00:00Z',
  },
  {
    album: 'Pacific Coast',
    name: 'cobalt-cove.jpg',
    width: 1600,
    height: 1000,
    palette: ['#0b1933', '#1c4c8c', '#060d1c', '#63b3ff'],
    format: 'jpg',
    mtime: '2026-10-20T14:50:00Z',
  },
]

async function setFileMtime(filePath, isoDate) {
  const dt = new Date(isoDate)
  await fsp.utimes(filePath, dt, dt)
}

async function main() {
  const force = process.argv.includes('--force')
  if (!force && fs.existsSync(MARKER_PATH)) {
    console.log('Fixtures already present at fixtures/photos (pass --force to regenerate).')
    return
  }

  await fsp.rm(FIXTURES_DIR, { recursive: true, force: true })
  await fsp.mkdir(path.join(FIXTURES_DIR, 'Kyoto Nights'), { recursive: true })
  await fsp.mkdir(path.join(FIXTURES_DIR, 'Pacific Coast'), { recursive: true })

  const hasSips = process.platform === 'darwin' && hasCmd('sips')
  const hasFfmpeg = hasCmd('ffmpeg')

  for (let i = 0; i < FIXTURE_SPECS.length; i++) {
    const spec = FIXTURE_SPECS[i]
    const svg = Buffer.from(makeSceneSvg(spec.width, spec.height, spec.palette, i + 1))
    const outDir = path.join(FIXTURES_DIR, spec.album)
    let outPath = path.join(outDir, spec.name)

    if (spec.format === 'exif-jpg') {
      const jpgBuf = await sharp(svg).jpeg({ quality: 86 }).toBuffer()
      const withExif = injectExifDateAndGps(jpgBuf, spec.exifDate)
      await fsp.writeFile(outPath, withExif)
    } else if (spec.format === 'heic') {
      if (hasSips) {
        const tmpPng = path.join(outDir, '_tmp-heic-src.png')
        await sharp(svg).png().toFile(tmpPng)
        const res = spawnSync('sips', ['-s', 'format', 'heic', tmpPng, '--out', outPath], {
          encoding: 'utf8',
        })
        await fsp.rm(tmpPng, { force: true })
        if (res.status !== 0 || !fs.existsSync(outPath)) {
          throw new Error(`sips failed to create HEIC fixture: ${res.stderr}`)
        }
      } else {
        // Non-macOS fallback: write PNG with clear note
        outPath = outPath.replace(/\.heic$/, '.png')
        await sharp(svg).png().toFile(outPath)
        console.warn('sips not available on this OS; wrote PNG fallback for HEIC fixture.')
      }
    } else if (spec.format === 'png') {
      await sharp(svg).png().toFile(outPath)
    } else if (spec.format === 'webp') {
      await sharp(svg).webp({ quality: 85 }).toFile(outPath)
    } else {
      await sharp(svg).jpeg({ quality: 86 }).toFile(outPath)
    }

    await setFileMtime(outPath, spec.mtime)
  }

  // Generate 1 short SILENT mp4 (explicitly -an: zero audio streams)
  if (hasFfmpeg) {
    const videoPath = path.join(FIXTURES_DIR, 'Kyoto Nights', 'night-rain-clip.mp4')
    const res = spawnSync(
      'ffmpeg',
      [
        '-y',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=#14243e:s=720x960:d=2:r=24',
        '-vf',
        "geq=r='clip(20+80*sin(2*PI*T/2 + X/220),0,255)':g='clip(35+90*cos(2*PI*T/2 + Y/260),0,255)':b='clip(85+110*sin(2*PI*T/2 + (X+Y)/340),0,255)'",
        '-an',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        videoPath,
      ],
      { encoding: 'utf8' }
    )
    if (res.status !== 0) {
      throw new Error(`ffmpeg failed to generate silent mp4 fixture: ${res.stderr}`)
    }
    await setFileMtime(videoPath, '2026-11-17T22:00:00Z')
  } else {
    console.warn('ffmpeg not found; skipped silent mp4 fixture.')
  }

  await fsp.writeFile(MARKER_PATH, `${new Date().toISOString()}\n`)
  console.log(
    `Generated fixtures in fixtures/photos: 2 albums, ${FIXTURE_SPECS.length} images` +
      (hasFfmpeg ? ' + 1 silent mp4' : '')
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
