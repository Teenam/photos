export interface MediaVariant {
  w: number
  src: string
}

export interface MediaVariants {
  avif: MediaVariant[]
  webp: MediaVariant[]
}

export interface ImageItem {
  id: string
  type: 'image'
  title: string
  date: string
  width: number
  height: number
  dominantColor: string
  blurDataUrl: string
  variants: MediaVariants
}

export interface VideoItem {
  id: string
  type: 'video'
  title: string
  date: string
  width: number
  height: number
  duration: number | null
  dominantColor: string
  blurDataUrl: string | null
  src: string
  variants: MediaVariants | null
}

export interface AudioItem {
  id: string
  type: 'audio'
  title: string
  date: string
  width: number
  height: number
  duration: number | null
  dominantColor: string
  src: string
}

export type MediaItem = ImageItem | VideoItem | AudioItem

export interface Album {
  slug: string
  title: string
  newestDate: string
  count: number
  coverId: string
  items: MediaItem[]
}

export interface Manifest {
  ambient: string | null
  albums: Album[]
}
