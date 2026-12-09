export interface MasonryEntry {
  el: HTMLElement
  aspectRatio: number // width / height
  extraHeight?: number // e.g. caption height below media
}

export interface MasonryOptions {
  maxColumns?: number
}

export function getColumnCount(viewportWidth: number, maxColumns?: number): number {
  let cols = 2
  if (viewportWidth >= 1100) cols = 4
  else if (viewportWidth >= 640) cols = 3
  return maxColumns ? Math.max(1, Math.min(maxColumns, cols)) : cols
}

export function getGap(viewportWidth: number): number {
  return viewportWidth >= 640 ? 18 : 12
}

export function getSizesAttr(maxColumns?: number): string {
  if (maxColumns === 2) {
    return '(min-width: 640px) min(50vw, 490px), 50vw'
  }
  if (maxColumns === 3) {
    return '(min-width: 640px) min(33.33vw, 420px), 50vw'
  }
  return '(min-width: 1100px) min(25vw, 386px), (min-width: 640px) 33vw, 50vw'
}

/**
 * Shortest-column JS masonry (left-to-right newest first).
 * Reserves exact item dimensions from manifest aspect ratios so CLS stays ~0.
 */
export function layoutMasonry(
  container: HTMLElement,
  entries: MasonryEntry[],
  options?: MasonryOptions
): void {
  const viewportWidth = window.innerWidth
  const padX = viewportWidth >= 640 ? 56 : 28
  const containerWidth =
    container.clientWidth || Math.max(0, Math.min(viewportWidth, 1600) - padX)
  if (containerWidth <= 0) return

  const cols = getColumnCount(viewportWidth, options?.maxColumns)
  const gap = getGap(viewportWidth)
  const colWidth = (containerWidth - gap * (cols - 1)) / cols
  const colHeights = new Array<number>(cols).fill(0)

  for (const entry of entries) {
    // Pick the leftmost shortest column
    let shortest = 0
    for (let c = 1; c < cols; c++) {
      if (colHeights[c] < colHeights[shortest] - 0.5) {
        shortest = c
      }
    }

    const x = shortest * (colWidth + gap)
    const y = colHeights[shortest]
    const safeRatio = Math.max(0.25, Math.min(4, entry.aspectRatio || 1))
    const mediaHeight = colWidth / safeRatio
    const totalHeight = mediaHeight + (entry.extraHeight ?? 0)

    entry.el.style.width = `${colWidth}px`
    entry.el.style.left = `${x}px`
    entry.el.style.top = `${y}px`

    colHeights[shortest] = y + totalHeight + gap
  }

  const maxHeight = Math.max(0, ...colHeights)
  container.style.height = `${Math.max(0, maxHeight - (entries.length > 0 ? gap : 0))}px`
}

export function observeMasonry(
  container: HTMLElement,
  entries: MasonryEntry[],
  options?: MasonryOptions
): () => void {
  let lastWidth = container.clientWidth
  let lastViewport = window.innerWidth
  layoutMasonry(container, entries, options)

  const maybeRelayout = () => {
    const nextWidth = container.clientWidth
    const nextViewport = window.innerWidth
    if (nextWidth === lastWidth && nextViewport === lastViewport) return
    lastWidth = nextWidth
    lastViewport = nextViewport
    layoutMasonry(container, entries, options)
  }

  const ro = new ResizeObserver(maybeRelayout)
  ro.observe(container)

  window.addEventListener('resize', maybeRelayout, { passive: true })

  return () => {
    ro.disconnect()
    window.removeEventListener('resize', maybeRelayout)
  }
}
