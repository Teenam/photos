import { defineConfig } from 'vite'
import fs from 'node:fs'
import path from 'node:path'

const generatedDir = path.resolve(process.cwd(), '.generated')

function serveGeneratedMedia() {
  return {
    name: 'serve-generated-media',
    configureServer(server: { middlewares: { use: (fn: (req: { url?: string }, res: { setHeader: (k: string, v: string) => void; end: (b: Buffer) => void }, next: () => void) => void) => void } }) {
      server.middlewares.use((req, res, next) => {
        if (!req.url) return next()
        const cleanUrl = decodeURIComponent(req.url.split('?')[0])
        if (cleanUrl !== '/manifest.json' && !cleanUrl.startsWith('/media/')) {
          return next()
        }
        const filePath = path.join(generatedDir, cleanUrl.replace(/^\/+/, ''))
        if (!filePath.startsWith(generatedDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
          return next()
        }
        const ext = path.extname(filePath).toLowerCase()
        const types: Record<string, string> = {
          '.json': 'application/json; charset=utf-8',
          '.avif': 'image/avif',
          '.webp': 'image/webp',
          '.jpg': 'image/jpeg',
          '.jpeg': 'image/jpeg',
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
