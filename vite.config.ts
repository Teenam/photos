import { defineConfig } from 'vite'
import fs from 'node:fs'
import path from 'node:path'

const generatedDir = path.resolve(process.cwd(), '.generated')
const WARN_BYTES = 800 * 1024 * 1024 // 800 MB

function dirSizeBytes(dirPath: string): number {
  let total = 0
  if (!fs.existsSync(dirPath)) return 0
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      total += dirSizeBytes(full)
    } else if (entry.isFile()) {
      total += fs.statSync(full).size
    }
  }
  return total
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function serveGeneratedMedia() {
  return {
    name: 'serve-generated-media',
    configureServer(server: {
      middlewares: {
        use: (
          fn: (
            req: { url?: string },
            res: { setHeader: (k: string, v: string) => void; end: (b: Buffer) => void },
            next: () => void
          ) => void
        ) => void
      }
    }) {
      server.middlewares.use((req, res, next) => {
        if (!req.url) return next()
        const cleanUrl = decodeURIComponent(req.url.split('?')[0])
        if (cleanUrl !== '/manifest.json' && !cleanUrl.startsWith('/media/')) {
          return next()
        }
        const filePath = path.join(generatedDir, cleanUrl.replace(/^\/+/, ''))
        if (
          !filePath.startsWith(generatedDir) ||
          !fs.existsSync(filePath) ||
          fs.statSync(filePath).isDirectory()
        ) {
          return next()
        }
        const ext = path.extname(filePath).toLowerCase()
        const types: Record<string, string> = {
          '.json': 'application/json; charset=utf-8',
          '.avif': 'image/avif',
          '.webp': 'image/webp',
          '.mp4': 'video/mp4',
          '.mov': 'video/quicktime',
          '.webm': 'video/webm',
          '.mp3': 'audio/mpeg',
          '.m4a': 'audio/mp4',
          '.wav': 'audio/wav',
        }
        res.setHeader('Content-Type', types[ext] ?? 'application/octet-stream')
        res.end(fs.readFileSync(filePath))
      })
    },
    closeBundle() {
      const distDir = path.resolve(process.cwd(), 'dist')
      const manifestSrc = path.join(generatedDir, 'manifest.json')
      if (fs.existsSync(manifestSrc)) {
        fs.copyFileSync(manifestSrc, path.join(distDir, 'manifest.json'))
      }
      const mediaSrc = path.join(generatedDir, 'media')
      const mediaDest = path.join(distDir, 'media')
      if (fs.existsSync(mediaSrc)) {
        fs.rmSync(mediaDest, { recursive: true, force: true })
        fs.cpSync(mediaSrc, mediaDest, { recursive: true })
      }
      const totalBytes = dirSizeBytes(distDir)
      console.log(`Total dist/ output size: ${formatBytes(totalBytes)}`)
      if (totalBytes > WARN_BYTES) {
        console.warn(
          `WARNING: dist/ is ${formatBytes(totalBytes)} (exceeds 800 MB; GitHub Pages cap is 1 GB).`
        )
      }
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [serveGeneratedMedia()],
  build: {
    target: 'es2022',
    minify: 'esbuild',
    sourcemap: false,
  },
})
