import type { ChunkKey, WorldRenderer } from './world-renderer.js'
import { Effect } from 'effect'
import type { ThreeDynamicBufferAttribute } from './three-surface.js'

export type ChunkUploadPart = {
  readonly visible: boolean
  readonly state: 'meshed' | 'uploaded' | 'unobservable'
}

export type ChunkUploadSnapshot = {
  readonly parts: ReadonlyArray<ChunkUploadPart>
}

export type UploadTracker = {
  readonly state: () => ChunkUploadPart['state']
  readonly watch: (attribute: ThreeDynamicBufferAttribute) => void
  readonly invalidate: (attribute: ThreeDynamicBufferAttribute) => void
  readonly reset: () => void
  readonly unobservable: () => void
}

const EMPTY_COUNT = 0

export const makeUploadTracker = (): UploadTracker => {
  const pending = new Set<ThreeDynamicBufferAttribute>()
  const watched = new Set<ThreeDynamicBufferAttribute>()
  let unsupported = false
  return {
    invalidate: (attribute) => {
      if (attribute.onUpload !== undefined) { pending.add(attribute) }
    },
    reset: () => { for (const attribute of watched) { pending.add(attribute) } },
    state: () => {
      if (unsupported) { return 'unobservable' }
      if (pending.size === EMPTY_COUNT) { return 'uploaded' }
      return 'meshed'
    },
    unobservable: () => { unsupported = true },
    watch: (attribute) => {
      if (attribute.onUpload === undefined) {
        unsupported = true
        return
      }
      watched.add(attribute)
      pending.add(attribute)
      attribute.onUpload(() => { pending.delete(attribute) })
    },
  }
}

const readers = new WeakMap<WorldRenderer, {
  readonly read: (key: ChunkKey) => Effect.Effect<ChunkUploadSnapshot | undefined>
  readonly enable: () => void
}>()

export const registerChunkUploadReader = (
  renderer: WorldRenderer,
  reader: (key: ChunkKey) => Effect.Effect<ChunkUploadSnapshot | undefined>,
  enable: () => void,
): WorldRenderer => {
  readers.set(renderer, { enable, read: reader })
  return renderer
}

export const enableChunkUpload = (renderer: WorldRenderer): void => { readers.get(renderer)?.enable() }

export const readChunkUpload = (
  renderer: WorldRenderer,
  key: ChunkKey,
): Effect.Effect<ChunkUploadSnapshot | undefined> => readers.get(renderer)?.read(key) ?? Effect.succeed(undefined)
