import './styles.css'
import type { Album, Manifest, MediaItem, MediaVariants } from './types'
import { initStarfield } from './starfield'
import { getSizesAttr, observeMasonry, type MasonryEntry } from './masonry'
import { formatDuration, Lightbox } from './lightbox'

const INSTAGRAM_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="0.9" fill="currentColor" stroke="none"/></svg>`

const X_SVG = `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>`

const PLAY_SVG = `<svg width="11" height="11" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><path d="M3 2.1L10.2 6L3 9.9V2.1Z"/></svg>`

const SOUND_OFF_SVG = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5L6 9H3v6h3l5 4V5z"/><path d="M22 9l-6 6M16 9l6 6"/></svg>`

const SOUND_ON_SVG = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5L6 9H3v6h3l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.8 5.5a9 9 0 0 1 0 13"/></svg>`

const AUDIO_GLYPH_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`

interface Route {
  albumSlug: string | null
  itemId: string | null
}

function parseHash(hash: string): Route {
  const clean = hash.replace(/^#\/?/, '').trim()
  if (!clean) return { albumSlug: null, itemId: null }
  const [rawAlbum, rawItem] = clean.split('/')
  return {
    albumSlug: rawAlbum ? decodeURIComponent(rawAlbum) : null,
    itemId: rawItem ? decodeURIComponent(rawItem) : null,
  }
}

function setHash(albumSlug: string | null, itemId: string | null = null, replace = false) {
  let next = ''
  if (albumSlug) {
    next = `#${encodeURIComponent(albumSlug)}`
    if (itemId) next += `/${encodeURIComponent(itemId)}`
  }
  if (window.location.hash === next) return
  if (replace) {
    const url = next || `${window.location.pathname}${window.location.search}`
    window.history.replaceState(null, '', url)
  } else {
    window.location.hash = next
  }
}

function buildSrcset(list: { w: number; src: string }[]): string {
  return list.map((v) => `./${v.src} ${v.w}w`).join(', ')
}

function pickCardSrc(variants: MediaVariants): string {
  const list = variants.webp
  const preferred = list.find((v) => v.w >= 960) ?? list[list.length - 1]
  return `./${preferred.src}`
}

function createPictureWithBlur(
  variants: MediaVariants,
  blurDataUrl: string | null,
  width: number,
  height: number,
  alt: string,
  priority: boolean,
  sizes = getSizesAttr()
): HTMLElement {
  const media = document.createElement('div')
  media.className = 'tile-media'
  media.style.aspectRatio = `${width} / ${height}`

  let blurImg: HTMLImageElement | null = null
  if (blurDataUrl) {
    blurImg = document.createElement('img')
    blurImg.className = 'tile-blur'
    blurImg.src = blurDataUrl
    blurImg.alt = ''
    blurImg.setAttribute('aria-hidden', 'true')
    media.appendChild(blurImg)
  }

  const picture = document.createElement('picture')
  picture.className = 'tile-picture'

  const avif = document.createElement('source')
  avif.type = 'image/avif'
  avif.srcset = buildSrcset(variants.avif)
  avif.sizes = sizes
  picture.appendChild(avif)

  const webp = document.createElement('source')
  webp.type = 'image/webp'
  webp.srcset = buildSrcset(variants.webp)
  webp.sizes = sizes
  picture.appendChild(webp)

  const img = document.createElement('img')
  img.className = 'tile-img'
  img.alt = alt
  img.width = width
  img.height = height
  img.decoding = 'async'
  img.loading = priority ? 'eager' : 'lazy'
  if (priority) {
    img.setAttribute('fetchpriority', 'high')
  }
  img.src = pickCardSrc(variants)

  const markLoaded = () => {
    img.classList.add('is-loaded')
    if (blurImg) {
      window.setTimeout(() => blurImg?.classList.add('is-hidden'), 420)
    }
  }

  if (img.complete && img.naturalWidth > 0) {
    markLoaded()
  } else {
    img.addEventListener('load', markLoaded, { once: true })
  }

  picture.appendChild(img)
  media.appendChild(picture)
  return media
}

function createAudioSurface(item: MediaItem): HTMLElement {
  const media = document.createElement('div')
  media.className = 'tile-media'
  media.style.aspectRatio = `${item.width} / ${item.height}`

  const card = document.createElement('div')
  card.className = 'tile-audio-card'

  const head = document.createElement('div')
  head.className = 'tile-audio-head'
  head.innerHTML = AUDIO_GLYPH_SVG

  const durText = item.type === 'audio' ? formatDuration(item.duration) : ''
  if (durText) {
    const dur = document.createElement('span')
    dur.className = 'tile-audio-duration'
    dur.textContent = durText
    head.appendChild(dur)
  }

  const title = document.createElement('div')
  title.className = 'tile-audio-title'
  title.textContent = item.title

  card.appendChild(head)
  card.appendChild(title)
  media.appendChild(card)
  return media
}

class App {
  private root: HTMLElement
  private manifest: Manifest = { ambient: null, albums: [] }
  private cleanupMasonry: (() => void) | null = null
  private lightbox: Lightbox | null = null
  private renderedAlbumSlug: string | null | undefined = undefined
  private tileMediaMap = new Map<string, HTMLElement>()

  // Ambient track (off by default, always)
  private ambientAudio: HTMLAudioElement | null = null
  private ambientPlaying = false
  private switcherEl: HTMLElement | null = null

  constructor(root: HTMLElement) {
    this.root = root
  }

  public async start() {
    const canvas = document.getElementById('starfield')
    if (canvas instanceof HTMLCanvasElement) {
      initStarfield(canvas)
    }

    try {
      const res = await fetch('./manifest.json')
      if (res.ok) {
        this.manifest = (await res.json()) as Manifest
      }
    } catch {
      // Render empty state quietly if manifest is missing
    }

    this.mountSwitcher()
    window.addEventListener('hashchange', () => this.syncRoute())
    this.syncRoute()
  }

  private mountSwitcher() {
    const albums = this.manifest.albums
    const hasAmbient = Boolean(this.manifest.ambient)
    if (albums.length <= 1 && !hasAmbient) return

    const nav = document.createElement('nav')
    nav.className = 'switcher'
    nav.setAttribute('aria-label', 'Albums')

    for (const album of albums) {
      const link = document.createElement('a')
      link.className = 'switcher-item'
      link.href = `#${encodeURIComponent(album.slug)}`
      link.dataset.slug = album.slug
      link.textContent = album.title
      nav.appendChild(link)
    }

    if (hasAmbient && this.manifest.ambient) {
      if (albums.length > 0) {
        const divider = document.createElement('span')
        divider.className = 'switcher-divider'
        divider.setAttribute('aria-hidden', 'true')
        nav.appendChild(divider)
      }

      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'ambient-toggle'
      btn.setAttribute('aria-pressed', 'false')
      btn.setAttribute('aria-label', 'Toggle ambient sound')
      btn.innerHTML = SOUND_OFF_SVG
      btn.addEventListener('click', () => this.toggleAmbient(btn))
      nav.appendChild(btn)
    }

    this.switcherEl = nav
    document.body.appendChild(nav)
  }

  private toggleAmbient(btn: HTMLButtonElement) {
    if (!this.manifest.ambient) return
    if (!this.ambientAudio) {
      const audio = new Audio(`./${this.manifest.ambient}`)
      audio.loop = true
      audio.preload = 'none'
      audio.volume = 0.45
      this.ambientAudio = audio
    }

    if (this.ambientPlaying) {
      this.ambientAudio.pause()
      this.ambientPlaying = false
      btn.setAttribute('aria-pressed', 'false')
      btn.innerHTML = SOUND_OFF_SVG
    } else {
      this.ambientPlaying = true
      btn.setAttribute('aria-pressed', 'true')
      btn.innerHTML = SOUND_ON_SVG
      void this.ambientAudio.play().catch(() => {
        this.ambientPlaying = false
        btn.setAttribute('aria-pressed', 'false')
        btn.innerHTML = SOUND_OFF_SVG
      })
    }
  }

  private updateSwitcherActive(activeSlug: string | null) {
    if (!this.switcherEl) return
    for (const item of this.switcherEl.querySelectorAll<HTMLAnchorElement>('.switcher-item')) {
      const isActive = item.dataset.slug === activeSlug
      item.classList.toggle('is-active', isActive)
      if (isActive) {
        item.setAttribute('aria-current', 'page')
      } else {
        item.removeAttribute('aria-current')
      }
    }
  }

  private syncRoute() {
    const albums = this.manifest.albums
    let route = parseHash(window.location.hash)

    // DESIGN.md: If there is only one album, open it directly.
    if (!route.albumSlug && albums.length === 1) {
      route = { albumSlug: albums[0].slug, itemId: null }
      setHash(albums[0].slug, null, true)
    }

    const album = route.albumSlug
      ? albums.find((a) => a.slug === route.albumSlug) ?? null
      : null

    if (route.albumSlug && !album) {
      setHash(null, null, true)
      this.renderHome()
      return
    }

    if (!album) {
      if (this.lightbox) {
        this.lightbox.close(true)
        this.lightbox = null
      }
      this.renderHome()
      return
    }

    if (this.renderedAlbumSlug !== album.slug) {
      this.renderAlbum(album)
    }

    if (route.itemId) {
      const idx = album.items.findIndex((i) => i.id === route.itemId)
      if (idx >= 0) {
        if (!this.lightbox) {
          this.openLightbox(album, idx)
        } else {
          this.lightbox.goTo(idx)
        }
      } else {
        setHash(album.slug, null, true)
      }
    } else if (this.lightbox) {
      this.lightbox.close(true)
      this.lightbox = null
    }
  }

  private buildShell(): { shell: HTMLElement; main: HTMLElement } {
    if (this.cleanupMasonry) {
      this.cleanupMasonry()
      this.cleanupMasonry = null
    }
    this.tileMediaMap.clear()
    this.root.innerHTML = ''

    const shell = document.createElement('div')
    shell.className = 'shell'

    const header = document.createElement('header')
    header.className = 'topbar'

    const wordmark = document.createElement('a')
    wordmark.className = 'wordmark'
    wordmark.href = '#'
    wordmark.textContent = 'teenam'
    wordmark.addEventListener('click', (e) => {
      if (this.manifest.albums.length <= 1) {
        e.preventDefault()
        window.scrollTo({ top: 0, behavior: 'smooth' })
      }
    })
    header.appendChild(wordmark)
    shell.appendChild(header)

    const main = document.createElement('main')
    main.className = 'main'
    shell.appendChild(main)

    const footer = document.createElement('footer')
    footer.className = 'footer'

    const socials = document.createElement('div')
    socials.className = 'footer-socials'

    const ig = document.createElement('a')
    ig.className = 'social-link'
    ig.href = 'https://instagram.com/teenamty'
    ig.target = '_blank'
    ig.rel = 'noopener noreferrer'
    ig.setAttribute('aria-label', 'Instagram @teenamty')
    ig.innerHTML = INSTAGRAM_SVG
    socials.appendChild(ig)

    const x = document.createElement('a')
    x.className = 'social-link'
    x.href = 'https://x.com/teenamty'
    x.target = '_blank'
    x.rel = 'noopener noreferrer'
    x.setAttribute('aria-label', 'X @teenamty')
    x.innerHTML = X_SVG
    socials.appendChild(x)

    footer.appendChild(socials)

    // The way back to the hub with all of teenam's apps.
    const home = document.createElement('a')
    home.className = 'footer-home'
    home.href = 'https://teenam.github.io/#photos'
    home.textContent = 'teenam.github.io'
    home.title = 'All apps'
    footer.appendChild(home)
    shell.appendChild(footer)

    this.root.appendChild(shell)
    return { shell, main }
  }

  private renderHome() {
    this.renderedAlbumSlug = null
    document.title = 'teenam'
    this.updateSwitcherActive(null)

    const { main } = this.buildShell()
    const albums = this.manifest.albums

    if (albums.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'empty-state'
      empty.textContent = 'No photos yet.'
      main.appendChild(empty)
      return
    }

    const masonry = document.createElement('section')
    masonry.className = 'masonry masonry--home'
    if (albums.length === 2 || albums.length === 3) {
      masonry.classList.add(`masonry--cols-${albums.length}`)
    }
    masonry.setAttribute('aria-label', 'Albums')
    main.appendChild(masonry)

    const coverSizes = getSizesAttr(albums.length)
    const fragment = document.createDocumentFragment()
    const entries: MasonryEntry[] = []

    albums.forEach((album, idx) => {
      const cover = album.items.find((i) => i.id === album.coverId) ?? album.items[0]
      const tile = document.createElement('article')
      tile.className = 'tile'

      const link = document.createElement('a')
      link.className = 'tile-trigger'
      link.href = `#${encodeURIComponent(album.slug)}`

      const glow = document.createElement('div')
      glow.className = 'tile-glow'
      glow.style.setProperty('--glow', cover.dominantColor)
      link.appendChild(glow)

      let media: HTMLElement
      if ((cover.type === 'image' || cover.type === 'video') && cover.variants) {
        media = createPictureWithBlur(
          cover.variants,
          cover.blurDataUrl,
          cover.width,
          cover.height,
          album.title,
          idx < 2,
          coverSizes
        )
      } else {
        media = createAudioSurface(cover)
      }
      link.appendChild(media)

      const caption = document.createElement('div')
      caption.className = 'album-caption'

      const title = document.createElement('span')
      title.className = 'album-caption-title'
      title.textContent = album.title

      const count = document.createElement('span')
      count.className = 'album-caption-count'
      count.textContent = String(album.count)

      caption.appendChild(title)
      caption.appendChild(count)
      link.appendChild(caption)

      tile.appendChild(link)
      fragment.appendChild(tile)

      entries.push({
        el: tile,
        aspectRatio: cover.width / cover.height,
        extraHeight: 38,
      })
    })

    // Position every tile off-DOM before appending so zero layout shift occurs on first paint
    this.cleanupMasonry = observeMasonry(masonry, entries, { maxColumns: albums.length })
    masonry.appendChild(fragment)
  }

  private renderAlbum(album: Album) {
    this.renderedAlbumSlug = album.slug
    document.title = `${album.title} — teenam`
    this.updateSwitcherActive(album.slug)

    const { main } = this.buildShell()

    const heading = document.createElement('div')
    heading.className = 'album-heading'

    const h1 = document.createElement('h1')
    h1.textContent = album.title

    const count = document.createElement('span')
    count.className = 'album-heading-count'
    count.textContent = `${album.count}`

    heading.appendChild(h1)
    heading.appendChild(count)
    main.appendChild(heading)

    const masonry = document.createElement('section')
    masonry.className = 'masonry'
    masonry.setAttribute('aria-label', album.title)
    main.appendChild(masonry)

    const fragment = document.createDocumentFragment()
    const entries: MasonryEntry[] = []

    album.items.forEach((item, idx) => {
      const tile = document.createElement('figure')
      tile.className = 'tile'

      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'tile-trigger'
      btn.setAttribute('aria-label', `Open ${item.title}`)
      btn.addEventListener('click', () => {
        setHash(album.slug, item.id, false)
      })

      const glow = document.createElement('div')
      glow.className = 'tile-glow'
      glow.style.setProperty('--glow', item.dominantColor)
      btn.appendChild(glow)

      let media: HTMLElement
      if (item.type === 'image') {
        media = createPictureWithBlur(
          item.variants,
          item.blurDataUrl,
          item.width,
          item.height,
          item.title,
          idx < 2
        )
      } else if (item.type === 'video') {
        if (item.variants) {
          media = createPictureWithBlur(
            item.variants,
            item.blurDataUrl,
            item.width,
            item.height,
            item.title,
            idx < 2
          )
        } else {
          media = document.createElement('div')
          media.className = 'tile-media'
          media.style.aspectRatio = `${item.width} / ${item.height}`
        }
        const play = document.createElement('span')
        play.className = 'tile-play'
        play.innerHTML = PLAY_SVG
        media.appendChild(play)
      } else {
        media = createAudioSurface(item)
      }

      this.tileMediaMap.set(item.id, media)
      btn.appendChild(media)
      tile.appendChild(btn)
      fragment.appendChild(tile)

      entries.push({
        el: tile,
        aspectRatio: item.width / item.height,
      })
    })

    // Position every tile off-DOM before appending so zero layout shift occurs on first paint
    this.cleanupMasonry = observeMasonry(masonry, entries)
    masonry.appendChild(fragment)
    window.scrollTo({ top: 0 })
  }

  private openLightbox(album: Album, index: number) {
    if (this.lightbox) {
      this.lightbox.close(true)
      this.lightbox = null
    }

    this.lightbox = new Lightbox({
      items: album.items,
      initialIndex: index,
      getTileMediaEl: (id) => this.tileMediaMap.get(id) ?? null,
      onNavigate: (item) => {
        setHash(album.slug, item.id, true)
      },
      onClose: () => {
        this.lightbox = null
        setHash(album.slug, null, true)
      },
    })
  }
}

const appRoot = document.getElementById('app')
if (appRoot) {
  const app = new App(appRoot)
  void app.start()
}
