import type { MediaItem, MediaVariants } from './types'

export function formatDuration(seconds: number | null): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return ''
  const total = Math.round(seconds)
  const mins = Math.floor(total / 60)
  const secs = total % 60
  return `${mins}:${secs.toString().padStart(2, '0')}`
}

function buildSrcset(list: { w: number; src: string }[]): string {
  return list.map((v) => `./${v.src} ${v.w}w`).join(', ')
}

function pickFallbackSrc(variants: MediaVariants): string {
  const list = variants.webp
  const preferred = list.find((v) => v.w >= 1600) ?? list[list.length - 1]
  return `./${preferred.src}`
}

function getLightboxSizes(width: number, height: number): string {
  const aspect = Math.max(0.25, Math.min(4, width > 0 && height > 0 ? width / height : 1))
  const ratio = Number(aspect.toFixed(4))
  return `(min-width: 640px) min(100vw - 112px, (100vh - 112px) * ${ratio}), min(100vw - 32px, (100vh - 92px) * ${ratio})`
}

function setSwitcherHidden(hidden: boolean) {
  const switcher = document.querySelector<HTMLElement>('.switcher')
  if (!switcher) return
  if (hidden) {
    switcher.setAttribute('aria-hidden', 'true')
    switcher.inert = true
  } else {
    switcher.removeAttribute('aria-hidden')
    switcher.inert = false
  }
}

export interface LightboxOptions {
  items: MediaItem[]
  initialIndex: number
  getTileMediaEl: (itemId: string) => HTMLElement | null
  onNavigate: (item: MediaItem) => void
  onClose: (lastItem: MediaItem) => void
}

export class Lightbox {
  private items: MediaItem[]
  private index: number
  private getTileMediaEl: (itemId: string) => HTMLElement | null
  private onNavigate: (item: MediaItem) => void
  private onClose: (lastItem: MediaItem) => void

  private root: HTMLDivElement
  private glowEl: HTMLDivElement
  private indexEl: HTMLSpanElement
  private closeBtn: HTMLButtonElement
  private stageEl: HTMLDivElement
  private frameEl: HTMLDivElement

  private isClosing = false
  private reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  private previousFocus: HTMLElement | null = null

  // Single-finger touch gesture state (multi-touch / zoomed viewport stays native for pinch-zoom)
  private touchActive = false
  private touchStartX = 0
  private touchStartY = 0
  private touchDeltaX = 0
  private touchDeltaY = 0
  private touchAxis: 'none' | 'x' | 'y' = 'none'

  constructor(opts: LightboxOptions) {
    this.items = opts.items
    this.index = Math.max(0, Math.min(opts.initialIndex, opts.items.length - 1))
    this.getTileMediaEl = opts.getTileMediaEl
    this.onNavigate = opts.onNavigate
    this.onClose = opts.onClose
    this.previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null

    this.root = document.createElement('div')
    this.root.className = 'lightbox'
    this.root.tabIndex = -1
    this.root.setAttribute('role', 'dialog')
    this.root.setAttribute('aria-modal', 'true')
    this.root.setAttribute('aria-label', 'Media viewer')

    this.glowEl = document.createElement('div')
    this.glowEl.className = 'lightbox-glow'
    this.root.appendChild(this.glowEl)

    const bar = document.createElement('div')
    bar.className = 'lightbox-bar'

    this.indexEl = document.createElement('span')
    this.indexEl.className = 'lightbox-index'
    bar.appendChild(this.indexEl)

    this.closeBtn = document.createElement('button')
    this.closeBtn.type = 'button'
    this.closeBtn.className = 'lightbox-close'
    this.closeBtn.setAttribute('aria-label', 'Close viewer')
    this.closeBtn.innerHTML = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.5 3.5L12.5 12.5M12.5 3.5L3.5 12.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`
    this.closeBtn.addEventListener('click', (e) => this.close(false, e.detail === 0))
    bar.appendChild(this.closeBtn)
    this.root.appendChild(bar)

    this.stageEl = document.createElement('div')
    this.stageEl.className = 'lightbox-stage'
    this.frameEl = document.createElement('div')
    this.frameEl.className = 'lightbox-frame'
    this.stageEl.appendChild(this.frameEl)
    this.root.appendChild(this.stageEl)

    this.stageEl.addEventListener('click', (e) => {
      if (e.target === this.stageEl) {
        this.close(false, false)
      }
    })

    this.bindEvents()
    this.mount()
  }

  private bindEvents() {
    window.addEventListener('keydown', this.handleKeyDown)
    window.addEventListener('resize', this.handleResize, { passive: true })
    this.stageEl.addEventListener('touchstart', this.handleTouchStart, { passive: true })
    this.stageEl.addEventListener('touchmove', this.handleTouchMove, { passive: false })
    this.stageEl.addEventListener('touchend', this.handleTouchEnd, { passive: true })
    this.stageEl.addEventListener('touchcancel', this.handleTouchEnd, { passive: true })
  }

  private unbindEvents() {
    window.removeEventListener('keydown', this.handleKeyDown)
    window.removeEventListener('resize', this.handleResize)
    this.stageEl.removeEventListener('touchstart', this.handleTouchStart)
    this.stageEl.removeEventListener('touchmove', this.handleTouchMove)
    this.stageEl.removeEventListener('touchend', this.handleTouchEnd)
    this.stageEl.removeEventListener('touchcancel', this.handleTouchEnd)
  }

  private handleResize = () => {
    this.updateGlowBounds()
  }

  private updateGlowBounds() {
    const item = this.items[this.index]
    const vw = window.innerWidth
    const vh = window.innerHeight
    const isDesktop = vw >= 640
    const maxW = Math.max(160, vw - (isDesktop ? 112 : 32))
    const maxH = Math.max(160, vh - (isDesktop ? 112 : 92))
    const aspect = Math.max(
      0.25,
      Math.min(4, item.width > 0 && item.height > 0 ? item.width / item.height : 1)
    )

    let displayW = maxW
    let displayH = maxW / aspect
    if (displayH > maxH) {
      displayH = maxH
      displayW = maxH * aspect
    }

    if (item.type === 'audio') {
      displayW = Math.min(vw * 0.9, 420)
      displayH = 220
    }

    const halo = isDesktop ? 240 : 140
    const glowW = Math.round(Math.min(vw * 0.96, displayW + halo))
    const glowH = Math.round(Math.min(vh * 0.9, displayH + halo))
    this.glowEl.style.setProperty('--glow-w', `${glowW}px`)
    this.glowEl.style.setProperty('--glow-h', `${glowH}px`)
  }

  private mount() {
    const item = this.items[this.index]
    const originEl = this.getTileMediaEl(item.id)
    const originRect = originEl ? originEl.getBoundingClientRect() : null

    document.documentElement.classList.add('lightbox-open')
    document.body.classList.add('lightbox-open')
    setSwitcherHidden(true)
    document.body.appendChild(this.root)

    this.renderCurrent()

    if (!this.reducedMotion && originRect && originRect.width > 0 && originRect.height > 0) {
      const targetRect = this.frameEl.getBoundingClientRect()
      if (targetRect.width > 0 && targetRect.height > 0) {
        const dx = originRect.left + originRect.width / 2 - (targetRect.left + targetRect.width / 2)
        const dy = originRect.top + originRect.height / 2 - (targetRect.top + targetRect.height / 2)
        const sx = originRect.width / targetRect.width
        const sy = originRect.height / targetRect.height

        this.frameEl.style.transition = 'none'
        this.frameEl.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`
        void this.frameEl.offsetWidth

        requestAnimationFrame(() => {
          this.root.classList.add('is-open')
          this.frameEl.style.transition = 'transform 280ms var(--ease)'
          this.frameEl.style.transform = 'translate3d(0, 0, 0) scale(1, 1)'
        })
      } else {
        requestAnimationFrame(() => this.root.classList.add('is-open'))
      }
    } else {
      this.root.classList.add('is-open')
    }

    this.root.focus({ preventScroll: true })
  }

  private renderCurrent() {
    const item = this.items[this.index]
    this.indexEl.textContent = `${this.index + 1} / ${this.items.length}`
    this.glowEl.style.setProperty('--glow', item.dominantColor)
    this.updateGlowBounds()

    // Pause any active media inside frame before replacing
    for (const media of this.frameEl.querySelectorAll('video, audio')) {
      ;(media as HTMLMediaElement).pause()
    }
    this.frameEl.innerHTML = ''
    this.frameEl.style.transform = ''
    this.frameEl.style.transition = ''

    if (item.type === 'image') {
      const picture = document.createElement('picture')
      const sizes = getLightboxSizes(item.width, item.height)

      const avif = document.createElement('source')
      avif.type = 'image/avif'
      avif.srcset = buildSrcset(item.variants.avif)
      avif.sizes = sizes
      picture.appendChild(avif)

      const webp = document.createElement('source')
      webp.type = 'image/webp'
      webp.srcset = buildSrcset(item.variants.webp)
      webp.sizes = sizes
      picture.appendChild(webp)

      const img = document.createElement('img')
      img.className = 'lightbox-img'
      img.alt = item.title
      img.src = pickFallbackSrc(item.variants)
      img.width = item.width
      img.height = item.height
      img.style.aspectRatio = `${item.width} / ${item.height}`
      img.decoding = 'async'
      img.style.backgroundImage = `url(${item.blurDataUrl})`
      img.style.backgroundSize = 'cover'
      picture.appendChild(img)

      this.frameEl.appendChild(picture)
    } else if (item.type === 'video') {
      const video = document.createElement('video')
      video.className = 'lightbox-video'
      video.controls = true
      video.playsInline = true
      // AUDIO RULE: always muted by default
      video.muted = true
      video.defaultMuted = true
      video.loop = true
      video.preload = 'metadata'
      if (item.variants) {
        video.poster = pickFallbackSrc(item.variants)
      }
      video.src = `./${item.src}`
      this.frameEl.appendChild(video)

      // Play muted inline unless reduced motion is active
      if (!this.reducedMotion) {
        video.muted = true
        void video.play().catch(() => {
          // Ignore autoplay restriction; native controls remain ready
        })
      }
    } else {
      const card = document.createElement('div')
      card.className = 'lightbox-audio-card'

      const title = document.createElement('h2')
      title.className = 'lightbox-audio-title'
      title.textContent = item.title
      card.appendChild(title)

      const dur = formatDuration(item.duration)
      if (dur) {
        const meta = document.createElement('div')
        meta.className = 'lightbox-audio-duration'
        meta.textContent = dur
        card.appendChild(meta)
      }

      // AUDIO RULE: never autoplay audio
      const audio = document.createElement('audio')
      audio.className = 'lightbox-audio-el'
      audio.controls = true
      audio.preload = 'metadata'
      audio.src = `./${item.src}`
      card.appendChild(audio)

      this.frameEl.appendChild(card)
    }
  }

  public goTo(nextIndex: number) {
    if (this.items.length <= 1) return
    const wrapped = (nextIndex + this.items.length) % this.items.length
    if (wrapped === this.index) return
    this.index = wrapped
    this.renderCurrent()
    this.onNavigate(this.items[this.index])
  }

  private getFocusableElements(): HTMLElement[] {
    return Array.from(
      this.root.querySelectorAll<HTMLElement>(
        'button, [href], video[controls], audio[controls], [tabindex]:not([tabindex="-1"])'
      )
    ).filter((el) => !el.hasAttribute('disabled') && el.offsetParent !== null)
  }

  private handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      this.close(false, true)
      return
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      this.goTo(this.index + 1)
      return
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      this.goTo(this.index - 1)
      return
    }
    if (e.key === 'Tab') {
      const focusable = this.getFocusableElements()
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
  }

  private isPinchZoomed(): boolean {
    const vv = window.visualViewport
    return Boolean(vv && vv.scale > 1.02)
  }

  private handleTouchStart = (e: TouchEvent) => {
    // Allow native pinch-zoom whenever more than one finger is down or viewport is zoomed
    if (e.touches.length !== 1 || this.isPinchZoomed()) {
      this.touchActive = false
      return
    }
    const target = e.target as HTMLElement | null
    if (target && (target.tagName === 'VIDEO' || target.tagName === 'AUDIO')) {
      this.touchActive = false
      return
    }
    this.touchActive = true
    this.touchStartX = e.touches[0].clientX
    this.touchStartY = e.touches[0].clientY
    this.touchDeltaX = 0
    this.touchDeltaY = 0
    this.touchAxis = 'none'
    this.frameEl.style.transition = 'none'
  }

  private handleTouchMove = (e: TouchEvent) => {
    if (!this.touchActive || e.touches.length !== 1 || this.isPinchZoomed()) {
      this.touchActive = false
      return
    }
    const dx = e.touches[0].clientX - this.touchStartX
    const dy = e.touches[0].clientY - this.touchStartY

    if (this.touchAxis === 'none') {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return
      this.touchAxis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'
    }

    this.touchDeltaX = dx
    this.touchDeltaY = dy

    if (this.touchAxis === 'x') {
      e.preventDefault()
      this.frameEl.style.transform = `translate3d(${dx * 0.45}px, 0, 0)`
    } else if (this.touchAxis === 'y' && dy > 0) {
      e.preventDefault()
      const progress = Math.min(1, dy / 260)
      const scale = 1 - progress * 0.08
      this.frameEl.style.transform = `translate3d(0, ${dy}px, 0) scale(${scale})`
      this.root.style.background = `rgba(5, 6, 10, ${(0.94 * (1 - progress * 0.45)).toFixed(3)})`
    }
  }

  private handleTouchEnd = () => {
    if (!this.touchActive) return
    this.touchActive = false

    if (this.touchAxis === 'x' && Math.abs(this.touchDeltaX) > 48) {
      if (this.touchDeltaX < 0) {
        this.goTo(this.index + 1)
      } else {
        this.goTo(this.index - 1)
      }
      return
    }

    if (this.touchAxis === 'y' && this.touchDeltaY > 85) {
      this.close(false, false)
      return
    }

    this.frameEl.style.transition = 'transform 220ms var(--ease)'
    this.frameEl.style.transform = 'translate3d(0, 0, 0) scale(1)'
    this.root.style.background = ''
  }

  public close(skipCallback = false, viaKeyboard = false) {
    if (this.isClosing) return
    this.isClosing = true
    this.unbindEvents()

    for (const media of this.frameEl.querySelectorAll('video, audio')) {
      ;(media as HTMLMediaElement).pause()
    }

    const lastItem = this.items[this.index]
    const destEl = this.getTileMediaEl(lastItem.id)
    const destRect = destEl ? destEl.getBoundingClientRect() : null
    const inViewport =
      destRect &&
      destRect.width > 0 &&
      destRect.height > 0 &&
      destRect.bottom > 0 &&
      destRect.top < window.innerHeight

    const finish = () => {
      this.root.remove()
      if (!document.querySelector('.lightbox')) {
        document.documentElement.classList.remove('lightbox-open')
        document.body.classList.remove('lightbox-open')
        setSwitcherHidden(false)
      }

      if (viaKeyboard) {
        const focusTarget = destEl?.closest<HTMLElement>('button, a') ?? this.previousFocus
        if (focusTarget && document.contains(focusTarget)) {
          focusTarget.focus({ preventScroll: true })
        }
      }
      if (!skipCallback) {
        this.onClose(lastItem)
      }
    }

    if (this.reducedMotion) {
      finish()
      return
    }

    if (inViewport && destRect) {
      const currentRect = this.frameEl.getBoundingClientRect()
      if (currentRect.width > 0 && currentRect.height > 0) {
        const dx =
          destRect.left + destRect.width / 2 - (currentRect.left + currentRect.width / 2)
        const dy =
          destRect.top + destRect.height / 2 - (currentRect.top + currentRect.height / 2)
        const sx = destRect.width / currentRect.width
        const sy = destRect.height / currentRect.height
        this.frameEl.style.transition = 'transform 240ms var(--ease)'
        this.frameEl.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`
      }
    }

    this.root.classList.remove('is-open')
    window.setTimeout(finish, 250)
  }
}
