import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, BlockId, LocalAxis, RenderDistanceChunks, blockIdOf, type ChunkCoord } from '@nerima-games/mc-kernel'
import type { Chunk } from '@nerima-games/mc-worldgen'
import { emptyBlocks, setBlockAt } from '@nerima-games/mc-worldgen/testing'
import { Effect, Option, Schema } from 'effect'
import type {
  ChunkMeshingWorkerPayload,
  ChunkMeshingWorkerResult,
} from '../src/application/chunk-meshing-worker.js'
import {
  attachChunkStoreRenderer,
  makeChunkStoreMesher,
  KERNEL_MESH_CONFIG,
  type RendererChunkStore,
} from '../src/application/chunk-store-mesher.js'
import { makeWorldRenderer } from '../src/application/world-renderer.js'
import type { WorkerPool } from '../src/application/worker-pool.js'
import { WorkerCountSchema } from '../src/domain/worker-parallelism.js'
import { FAKE_CANVAS, makeFakeThree } from './support/fake-three.js'
import { chunkCoord } from './support/kernel-brands.js'

const ORIGIN = chunkCoord(0, 0)
const FAR = chunkCoord(100, 0)

const world = () => {
  const blocks = emptyBlocks()
  const place = (lx: number, y: number, lz: number) => {
    setBlockAt(blocks, LocalAxis(lx), BlockAxis(y), LocalAxis(lz), BlockId(Option.getOrThrow(blockIdOf('stone'))))
  }
  place(1, 10, 1)
  const resident: Chunk = {
    biomes: Array.from({ length: 256 }, () => 'PLAINS' as const),
    blocks,
    coord: ORIGIN,
  }
  return { place, resident }
}

const info = (mesh: { readonly info?: unknown } | undefined) => mesh?.info

describe('partial re-meshing through the chunk store mesher', () => {
  it.effect('handles absent, uncached, coarse, repeated, and cancelled worker preparations', () =>
    Effect.gen(function* () {
      const { resident } = world()
      const layers = { crossPlants: [], fluids: [], opaque: [], specialBlocks: [], transparentSolid: [], water: [] }
      const workerPool: Pick<WorkerPool<ChunkMeshingWorkerPayload, ChunkMeshingWorkerResult>, 'cancel' | 'concurrency' | 'submit'> = {
        cancel: () => Effect.succeed(0),
        concurrency: Schema.decodeUnknownSync(WorkerCountSchema)(1),
        submit: () => Effect.succeed({ _tag: 'completed', result: { _tag: 'meshed', layers } }),
      }
      const missing = makeChunkStoreMesher(
        { neighbours: () => Effect.succeed({}), peek: () => Effect.succeed(undefined) },
        KERNEL_MESH_CONFIG,
        { partialRemesh: true, workerPool },
      )
      expect(yield* missing.workerPipeline!.partial(ORIGIN)).toStrictEqual({ _tag: 'absent' })
      expect(yield* missing.workerPipeline!.full(ORIGIN)).toStrictEqual({ _tag: 'absent' })

      let camera = FAR
      const mesher = makeChunkStoreMesher(
        { neighbours: () => Effect.succeed({}), peek: () => Effect.succeed(resident) },
        KERNEL_MESH_CONFIG,
        { cameraChunk: () => camera, partialRemesh: true, renderDistance: RenderDistanceChunks(8), workerPool },
      )
      expect(yield* mesher.workerPipeline!.partial(ORIGIN)).toStrictEqual({ _tag: 'full' })
      camera = ORIGIN
      expect(yield* mesher.workerPipeline!.partial(ORIGIN)).toStrictEqual({ _tag: 'full' })
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const prepared = yield* mesher.workerPipeline!.full(ORIGIN)
        expect(prepared._tag).toBe('prepared')
        if (prepared._tag === 'prepared') { prepared.value.commit() }
      }

      const cancelled = makeChunkStoreMesher(
        { neighbours: () => Effect.succeed({}), peek: () => Effect.succeed(resident) },
        KERNEL_MESH_CONFIG,
        { workerPool: { ...workerPool, submit: () => Effect.succeed({ _tag: 'cancelled' }) } },
      )
      expect(yield* cancelled.workerPipeline!.full(ORIGIN)).toStrictEqual({ _tag: 'cancelled' })
    }),
  )

  it.effect('applies a partial edit while all worker slots are occupied', () =>
    Effect.gen(function* () {
      const { place, resident } = world()
      const layers = { crossPlants: [], fluids: [], opaque: [], specialBlocks: [], transparentSolid: [], water: [] }
      const submitted: Array<string> = []
      const finishes: Array<() => void> = []
      const workerPool: Pick<WorkerPool<ChunkMeshingWorkerPayload, ChunkMeshingWorkerResult>, 'cancel' | 'concurrency' | 'submit'> = {
        cancel: () => Effect.succeed(0),
        concurrency: Schema.decodeUnknownSync(WorkerCountSchema)(1),
        submit: (key) => {
          submitted.push(key)
          if (key === '0,0') { return Effect.succeed({ _tag: 'completed', result: { _tag: 'meshed', layers } }) }
          return Effect.promise(() => new Promise((resolve) => {
            finishes.push(() => resolve({ _tag: 'completed', result: { _tag: 'meshed', layers } }))
          }))
        },
      }
      let batch: Readonly<{ changed: ReadonlyArray<ChunkCoord>; removed: ReadonlyArray<ChunkCoord> }> = { changed: [ORIGIN], removed: [] }
      const store: RendererChunkStore = {
        getLight: () => Effect.succeed({ _tag: 'Light', block: 15, sky: 15 }),
        neighbours: () => Effect.succeed({}),
        peek: (coord) => Effect.succeed({ ...resident, coord }),
        subscribeDirty: Effect.succeed({
          drain: Effect.sync(() => { const next = batch; batch = { changed: [], removed: [] }; return next }),
          unsubscribe: Effect.void,
        }),
      }
      const renderer = yield* makeWorldRenderer(makeFakeThree(), FAKE_CANVAS, { height: 360, width: 640 })
      const attachment = yield* attachChunkStoreRenderer(renderer, store, { partialRemesh: true, workerPool })
      for (let frame = 0; frame < 20 && (yield* attachment.chunkStatistics(ORIGIN)) === undefined; frame += 1) { yield* attachment.update }
      expect((yield* attachment.chunkStatistics(ORIGIN))?.remesh.kind).toBe('full')
      batch = { changed: [chunkCoord(1, 0), chunkCoord(2, 0)], removed: [] }
      yield* attachment.update
      for (let turn = 0; turn < 20; turn += 1) { yield* Effect.yieldNow }
      expect(submitted).toHaveLength(3)
      place(8, 20, 8)
      batch = { changed: [ORIGIN], removed: [] }
      yield* attachment.update
      expect((yield* attachment.chunkStatistics(ORIGIN))?.remesh.kind).toBe('partial')
      expect(submitted).toHaveLength(3)
      yield* attachment.detach
      finishes.forEach((finish) => finish())
      yield* renderer.dispose
    }),
  )
  it.effect('re-meshes only the edited box, until the chunk is cancelled', () =>
    Effect.gen(function* () {
      const { place, resident } = world()
      const mesher = makeChunkStoreMesher(
        { neighbours: () => Effect.succeed({}), peek: () => Effect.succeed(resident) },
        KERNEL_MESH_CONFIG,
        { partialRemesh: true },
      )

      expect(info(yield* mesher(ORIGIN))).toStrictEqual({ lod: 0, remesh: { kind: 'full' } })
      place(8, 20, 8)
      const edited = yield* mesher(ORIGIN)
      expect(info(edited)).toStrictEqual({
        lod: 0,
        remesh: { kind: 'partial', region: { max: [10, 22, 10], min: [7, 19, 7] } },
      })
      expect(edited).toHaveLength(12)

      yield* mesher.cancel!(ORIGIN)
      expect(info(yield* mesher(ORIGIN))).toStrictEqual({ lod: 0, remesh: { kind: 'full' } })
    }))

  it.effect('meshes fully away from the finest LOD and drops what it had cached', () =>
    Effect.gen(function* () {
      const { resident } = world()
      let camera: ChunkCoord = ORIGIN
      const mesher = makeChunkStoreMesher(
        { neighbours: () => Effect.succeed({}), peek: () => Effect.succeed(resident) },
        KERNEL_MESH_CONFIG,
        { cameraChunk: () => camera, partialRemesh: true, renderDistance: RenderDistanceChunks(8) },
      )
      yield* mesher(ORIGIN)

      camera = FAR
      const coarse = yield* mesher(ORIGIN)
      expect(coarse?.info?.lod).toBeGreaterThan(0)
      expect(coarse?.info?.remesh).toStrictEqual({ kind: 'full' })
      camera = ORIGIN
      expect(info(yield* mesher(ORIGIN))).toStrictEqual({ lod: 0, remesh: { kind: 'full' } })
    }))

  it.effect('uses the worker for the full mesh only and reports statistics while attached', () =>
    Effect.gen(function* () {
      const { place, resident } = world()
      let submitted = 0
      const layers = { crossPlants: [], fluids: [], opaque: [], specialBlocks: [], transparentSolid: [], water: [] }
      const workerPool: Pick<
        WorkerPool<ChunkMeshingWorkerPayload, ChunkMeshingWorkerResult>,
        'cancel' | 'concurrency' | 'submit'
      > = {
        cancel: () => Effect.succeed(0),
        concurrency: Schema.decodeUnknownSync(WorkerCountSchema)(1),
        submit: () => Effect.sync(() => {
          submitted += 1
          return { _tag: 'completed' as const, result: { _tag: 'meshed' as const, layers } }
        }),
      }
      let batch: Readonly<{ changed: ReadonlyArray<ChunkCoord>; removed: ReadonlyArray<ChunkCoord> }> =
        { changed: [ORIGIN], removed: [] }
      const store: RendererChunkStore = {
        getLight: () => Effect.succeed({ _tag: 'Light' as const, block: 15, sky: 15 }),
        neighbours: () => Effect.succeed({}),
        peek: () => Effect.succeed(resident),
        subscribeDirty: Effect.succeed({
          drain: Effect.sync(() => {
            const next = batch
            batch = { changed: [], removed: [] }
            return next
          }),
          unsubscribe: Effect.void,
        }),
      }
      const renderer = yield* makeWorldRenderer(makeFakeThree(), FAKE_CANVAS, { height: 360, width: 640 })
      const attachment = yield* attachChunkStoreRenderer(renderer, store, { partialRemesh: true, workerPool })
      expect(yield* attachment.chunkStatistics(ORIGIN)).toBeUndefined()

      yield* attachment.update
      for (let frame = 0; frame < 20 && (yield* attachment.chunkStatistics(ORIGIN)) === undefined; frame += 1) { yield* attachment.update }
      expect((yield* attachment.chunkStatistics(ORIGIN))?.remesh).toStrictEqual({ kind: 'full' })

      place(8, 20, 8)
      batch = { changed: [ORIGIN], removed: [] }
      yield* attachment.update
      const statistics = yield* attachment.chunkStatistics(ORIGIN)
      expect(statistics?.remesh.kind).toBe('partial')
      expect(statistics?.quads.opaque).toBe(6)
      expect(submitted).toBe(1)

      batch = { changed: [], removed: [ORIGIN] }
      yield* attachment.update
      expect(yield* attachment.chunkStatistics(ORIGIN)).toBeUndefined()
      yield* attachment.detach
    }))

  it.effect('counts water apart from the other fluids, and each fluid quad once', () =>
    Effect.gen(function* () {
      const { resident } = world()
      for (const [lx, name] of [[4, 'water'], [10, 'lava']] as const) {
        const block = BlockId(Option.getOrThrow(blockIdOf(name)))
        setBlockAt(resident.blocks, LocalAxis(lx), BlockAxis(30), LocalAxis(4), block)
      }
      let drained = false
      const store: RendererChunkStore = {
        getLight: () => Effect.succeed({ _tag: 'Light' as const, block: 15, sky: 15 }),
        neighbours: () => Effect.succeed({}),
        peek: () => Effect.succeed(resident),
        subscribeDirty: Effect.succeed({
          drain: Effect.sync(() => {
            const changed = [ORIGIN].slice(Number(drained))
            drained = true
            return { changed, removed: [] }
          }),
          unsubscribe: Effect.void,
        }),
      }
      const renderer = yield* makeWorldRenderer(makeFakeThree(), FAKE_CANVAS, { height: 360, width: 640 })
      const attachment = yield* attachChunkStoreRenderer(renderer, store)
      yield* attachment.update
      const { quads } = (yield* attachment.chunkStatistics(ORIGIN))!
      const mesh = yield* makeChunkStoreMesher(store)(ORIGIN)

      expect(quads.water).toBeGreaterThan(0)
      expect(quads.fluid).toBeGreaterThan(0)
      expect(quads.water + quads.fluid).toBe(mesh?.fluids?.length)
      yield* attachment.detach
    }))
})
