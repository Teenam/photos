export interface MasonryEntry {
  el: HTMLElement
  aspectRatio: number // width / height
  extraHeight?: number // e.g. caption height below media
}

export function getColumnCount(viewportWidth: number): number {
  if (viewportWidth >= 1100) return 4
  if (viewportWidth >= 640) return 3
  return 2
}

export function getGap(viewportWidth: number): number {
  return viewportWidth >= 640 ? 18 : 12
}

export function getSizesAttr(): string {
  return '(min-width: 1100px) min(25vw, 386px), (min-width: 640px) 33vw, 50vw'
}

/**
 * Shortest-column JS masonry (left-to-right newest first).
 * Reserves exact item dimensions from manifest aspect ratios so CLS stays ~0.
 */
export function layoutMasonry(container: HTMLElement, entries: MasonryEntry[]): void {
  const viewportWidth = window.innerWidth
  const padX = viewportWidth >= 640 ? 56 : 28
  const containerWidth =
    container.clientWidth || Math.max(0, Math.min(viewportWidth, 1600) - padX)
  if (containerWidth <= 0) return

  const cols = getColumnCount(viewportWidth)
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
  entries: MasonryEntry[]
): () => void {
  layoutMasonry(container, entries)

  const ro = new ResizeObserver(() => {
    layoutMasonry(container, entries)
  })
  ro.observe(container)

  const onResize = () => layoutMasonry(container, entries)
  window.addEventListener('resize', onResize, { passive: true })

  return () => {
    ro.disconnect()
    window.removeEventListener('resize', onResize)
  }
}
