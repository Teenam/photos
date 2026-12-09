# DESIGN.md — teenam photos

Read this before touching any UI. Every rule has a reason; if you break one, say which and why.

## What this site is
A quiet place to host a few good photos. The owner's only job is to drop files into a Google Drive folder
(My Drive › teenam-site › <album>, from the Mac's Google Drive app or the phone's Drive app). Folder name = album. Everything else —
resizing, ordering, the page — happens by itself. If a change ever requires the owner to edit JSON,
rename files, or run a command to publish, it is wrong.

## The feeling: glowy, ethereal, calm
Night sky, faint stars, photos that seem to give off their own light. Think of looking at prints on
a light table in a dark room. Slow, soft, nothing shouts.

**One light, with a reason: the photo.** Each photo gets a soft glow behind it in its own dominant
colour (computed at build time). That is the only glow on the page. No glowing text, no glowing
buttons, no neon borders. The current site's glowing "PORTFOLIO" title is the opposite of this.

## Tokens
| Token | Value | Job |
| --- | --- | --- |
| `--bg` | `#05060a` | Night. Near-black with a hint of blue, never pure `#000` |
| `--bg-raised` | `rgba(16,18,26,.62)` + `backdrop-filter: blur(20px) saturate(160%)` | Floating controls only (album switcher, lightbox bar). Solid `#10121a` under `prefers-reduced-transparency` |
| `--hairline` | `rgba(255,255,255,.08)` | 0.5–1px borders on floating controls |
| `--text` | `rgba(236,238,245,.92)` | Album titles, captions |
| `--text-dim` | `rgba(236,238,245,.52)` | Counts, dates, footer |
| `--glow` | per-photo dominant colour, `filter: blur(40px)`, opacity .35 (.5 on hover/focus) | The one light |
| `--radius-photo` | `6px` | Photos read as prints, barely rounded |
| `--radius-control` | `999px` | Pills for the few controls |
| `--gap` | `12px` mobile, `18px` desktop | Masonry gutter, equal on both axes |
| `--ease` | `cubic-bezier(.2,.8,.2,1)` | Ease-out for everything; never linear, never bounce |

## Type
- **One voice face:** Cormorant Garamond (300, 400, 300 italic) for the wordmark and album titles. Load
  only those weights, `display=swap`.
- **Everything else:** system UI (`-apple-system, system-ui, sans-serif`), 13–15px.
- Sentence case. At most **one** tracked uppercase label on a page, if any. No Playfair, no Raleway,
  no Font Awesome.
- Wordmark: small, `teenam` in Cormorant italic 22px, top-left. No hero title (owner's choice).

## Layout
- **Home:** wordmark, then album tiles in the same masonry: each tile is the album's newest photo
  (cover), title under it in Cormorant, count in `--text-dim`. If there is only one album, open it
  directly.
- **Album:** masonry columns — 2 on phones (<640px), 3 at ≥640, 4 at ≥1100, max content width 1600px.
  Order is newest first, **left-to-right then down**: place each photo in the currently shortest
  column using its known aspect ratio (not CSS `columns`, which orders top-to-bottom). Width/height
  reserved from the manifest so nothing jumps while loading.
- **Album switcher:** one floating glass pill bar, bottom-centre on phones (thumb reach,
  respects `env(safe-area-inset-bottom)`), top-right on desktop. Album names only. This is the only
  persistent chrome.
- **Lightbox:** tap a photo → it grows from its tile into full view (shared-element feel, 280ms).
  Background dims to `--bg` at .94 with the photo's glow behind it. Swipe/arrow keys for next/prev,
  swipe down or Esc to close, pinch-zoom allowed. One small glass bar: index ("4 / 23"), close.
  No download, share or info buttons.
- **Footer:** Instagram and X (@teenamty) as two small inline SVG marks + "teenam" in `--text-dim`.

## Motion
- Photos **blur-up**: a tiny inline placeholder (from the manifest) sharpens into the real image on
  load, 400ms. No fade-up-on-scroll, no stagger choreography.
- Starfield: a few hundred dim points on one `<canvas>`, slow drift, a rare soft twinkle.
  Device-pixel-ratio capped at 2, paused when the tab is hidden, static under
  `prefers-reduced-motion`. It sits behind everything and must never compete with a photo.
- No loading screen. Content paints on first frame; photos blur up as they arrive.
- Every pressable thing has a pressed state (scale .97, 120ms).

## Video and audio
- Videos in an album are masonry items with a poster frame and a small play glyph; they play
  **muted, inline** in the lightbox with native controls.
- Audio files in an album are items with a quiet waveform-less card (title in Cormorant, duration).
- Ambient track: one optional file (`_ambient.mp3` at the top of the Drive folder). A tiny sound toggle in the switcher bar,
  **off by default, always**. Hidden entirely if no file exists. Never autoplay anything with sound.

## The tells to remove (from the current site)
| Current | Why it reads as generated | Replace with |
| --- | --- | --- |
| Emoji folder icons (🎥 📄) | Mixed glyph sets, no drawing | Real cover photos |
| Glass cards around content | Glass belongs on controls, not content | Photos sit straight on the night |
| Glowing "PORTFOLIO" title | Glow with no source or job | Small wordmark; glow only behind photos |
| Three serif/sans families + Font Awesome | Nobody chose | Cormorant + system |
| Tracked uppercase on every label | Habit, not hierarchy | Sentence case |
| Floating three.js polyhedra + HDR | Ten effects, none about the photos | Starfield only |
| Loading gate ("LOADING COLLECTION") | Blocks content for show | Instant paint, blur-up |
| Version badge "v1.5.7" | Badge that changes no decision | Remove |

## Performance budget (pass/fail)
- JS ≤ 60 KB gzipped total. No three.js, no animation library heavier than ~10 KB.
- Runtime third-party requests: Google Fonts only.
- Largest Contentful Paint < 2.0s on a throttled 4G phone; CLS < 0.02.
- Photos: AVIF + WebP (no JPEG copies: keeps the Pages site under its 1 GB cap), `srcset` at 480/960/1600/2400, `loading="lazy"` below the
  fold, `decoding="async"`, `fetchpriority="high"` on the first two.
- EXIF and GPS stripped from every served file.
