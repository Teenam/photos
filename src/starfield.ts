interface Star {
  x: number
  y: number
  r: number
  baseAlpha: number
  vx: number
  vy: number
  twinkleAmp: number
  twinkleSpeed: number
  phase: number
  tint: string
}

const TINTS = ['236, 238, 245', '214, 224, 255', '245, 240, 232']

export function initStarfield(canvas: HTMLCanvasElement): () => void {
  const ctx = canvas.getContext('2d')
  if (!ctx) return () => {}

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
  let reducedMotion = reducedMotionQuery.matches
  let width = 0
  let height = 0
  let dpr = 1
  let stars: Star[] = []
  let rafId = 0
  let lastTime = 0

  function seedStars() {
    const area = width * height
    const count = Math.max(140, Math.min(280, Math.round(area / 6200)))
    stars = Array.from({ length: count }, (_, i) => {
      const twinkles = i % 8 === 0
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        r: 0.45 + Math.random() * 0.9,
        baseAlpha: 0.09 + Math.random() * 0.3,
        vx: (Math.random() - 0.5) * 1.4,
        vy: -(1.2 + Math.random() * 2.6),
        twinkleAmp: twinkles ? 0.16 + Math.random() * 0.14 : 0,
        twinkleSpeed: twinkles ? 0.35 + Math.random() * 0.45 : 0,
        phase: Math.random() * Math.PI * 2,
        tint: TINTS[i % TINTS.length],
      }
    })
  }

  function resize() {
    width = window.innerWidth
    height = window.innerHeight
    dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    ctx!.setTransform(dpr, 0, 0, dpr, 0, 0)
    seedStars()
    drawFrame(performance.now(), 0)
  }

  function drawFrame(now: number, dtSec: number) {
    ctx!.clearRect(0, 0, width, height)
    const t = now * 0.001

    for (const s of stars) {
      if (dtSec > 0) {
        s.x += s.vx * dtSec
        s.y += s.vy * dtSec
        if (s.y < -4) s.y = height + 4
        if (s.y > height + 4) s.y = -4
        if (s.x < -4) s.x = width + 4
        if (s.x > width + 4) s.x = -4
      }

      let alpha = s.baseAlpha
      if (s.twinkleAmp > 0 && !reducedMotion) {
        const wave = Math.sin(t * s.twinkleSpeed + s.phase)
        // Rare soft twinkle: only lift gently near the crest of the sine wave
        if (wave > 0.65) {
          alpha += ((wave - 0.65) / 0.35) * s.twinkleAmp
        }
      }

      ctx!.fillStyle = `rgba(${s.tint}, ${Math.min(0.55, alpha).toFixed(3)})`
      ctx!.beginPath()
      ctx!.arc(s.x, s.y, s.r, 0, Math.PI * 2)
      ctx!.fill()
    }
  }

  function tick(now: number) {
    if (document.hidden || reducedMotion) {
      rafId = 0
      return
    }
    const dtSec = lastTime ? Math.min(0.1, (now - lastTime) / 1000) : 0
    lastTime = now
    drawFrame(now, dtSec)
    rafId = window.requestAnimationFrame(tick)
  }

  function start() {
    if (rafId || document.hidden || reducedMotion) return
    lastTime = 0
    rafId = window.requestAnimationFrame(tick)
  }

  function stop() {
    if (!rafId) return
    window.cancelAnimationFrame(rafId)
    rafId = 0
  }

  function handleVisibility() {
    if (document.hidden) {
      stop()
    } else {
      start()
    }
  }

  function handleReducedMotion(e: MediaQueryListEvent) {
    reducedMotion = e.matches
    if (reducedMotion) {
      stop()
      drawFrame(performance.now(), 0)
    } else {
      start()
    }
  }

  let resizeTimer = 0
  function handleResize() {
    window.clearTimeout(resizeTimer)
    resizeTimer = window.setTimeout(resize, 120)
  }

  resize()
  start()

  window.addEventListener('resize', handleResize, { passive: true })
  document.addEventListener('visibilitychange', handleVisibility)
  reducedMotionQuery.addEventListener('change', handleReducedMotion)

  return () => {
    stop()
    window.clearTimeout(resizeTimer)
    window.removeEventListener('resize', handleResize)
    document.removeEventListener('visibilitychange', handleVisibility)
    reducedMotionQuery.removeEventListener('change', handleReducedMotion)
  }
}
