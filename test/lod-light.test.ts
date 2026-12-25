import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, BlockId, LocalAxis, RenderDistanceChunks } from '@nerima-games/mc-kernel'
import type { Chunk, LightReading } from '@nerima-games/mc-worldgen'
import { CHUNK_HEIGHT } from '@nerima-games/mc-worldgen'
import { CHUNK_SIZE, blockIndex } from '@nerima-games/mc-meshing'
import { emptyBlocks, setBlockAt } from '@nerima-games/mc-worldgen/testing'
import { Effect, Schema } from 'effect'
import { processChunkMeshingWorkerRequest } from '../src/application/chunk-meshing-worker'
import {
  type ChunkStoreMeshingOptions,
  KERNEL_MESH_CONFIG,
  makeChunkStoreLightColor,
  makeChunkStoreMesher,
} from '../src/application/chunk-store-mesher'
import type { MeshQuad } from '../src/domain/chunk-geometry'
import { WorkerCountSchema } from '../src/domain/worker-parallelism.js'
import { chunkCoord } from './support/kernel-brands'

const STONE = 2
const BASE_HEIGHT = 10
const COORD = chunkCoord(0, 0)
const RENDER_DISTANCE = RenderDistanceChunks(8)
const LOD_CASES = [
  { cameraDistance: 0, lod: 0 },
  { cameraDistance: 4, lod: 1 },
  { cameraDistance: 8, lod: 2 },
] as const

/** Ground with one-block steps at odd and even columns, plus a floating slab so every direction has faces. */
const steppedHeight = (lx: number, lz: number): number => BASE_HEIGHT + ((lx * 7 + lz * 5 + ((lx * lz) % 3)) % 4)

const steppedChunk = (): Chunk => {
  const blocks = emptyBlocks()
  const place = (lx: number, y: number, lz: number): void => {
    setBlockAt(blocks, LocalAxis(lx), BlockAxis(y), LocalAxis(lz), BlockId(STONE))
  }
  for (let lx = 0; lx < CHUNK_SIZE; lx += 1) {
    for (let lz = 0; lz < CHUNK_SIZE; lz += 1) {
      for (let y = 0; y <= steppedHeight(lx, lz); y += 1) {
        place(lx, y, lz)
      }
      for (let y = 30 + steppedHeight(lx, lz); y < 50; y += 1) {
        place(lx, y, lz)
      }
    }
  }
  return { biomes: Array.from({ length: CHUNK_SIZE * CHUNK_SIZE }, () => 'PLAINS' as const), blocks, coord: COORD }
}

const isSolid = (resident: Chunk, x: number, y: number, z: number): boolean =>
  x >= 0 && x < CHUNK_SIZE && z >= 0 && z < CHUNK_SIZE && y >= 0 && y < CHUNK_HEIGHT &&
  resident.blocks[blockIndex(x, y, z)] !== 0

/** Every air cell is in full daylight and every solid cell is dark, as light propagation leaves them. */
const daylightStore = (resident: Chunk) => ({
  getLight: (position: { readonly x: number; readonly y: number; readonly z: number }): Effect.Effect<LightReading> => {
    if (isSolid(resident, position.x, position.y, position.z)) {
      return Effect.succeed({ _tag: 'Light', block: 0, sky: 0 })
    }
    return Effect.succeed({ _tag: 'Light', block: 0, sky: 15 })
  },
  neighbours: () => Effect.succeed({}),
  peek: () => Effect.succeed(resident),
})

const structuredCloneWorkerPool: NonNullable<ChunkStoreMeshingOptions['workerPool']> = {
  cancel: () => Effect.succeed(0),
  concurrency: Schema.decodeUnknownSync(WorkerCountSchema)(1),
  submit: (_key, payload) =>
    Effect.succeed({
      _tag: 'completed',
      result: structuredClone(processChunkMeshingWorkerRequest({ id: 1, payload: structuredClone(payload) }).result),
    }),
}

const meshAt = (
  resident: Chunk,
  cameraDistance: number,
  pool: Pick<ChunkStoreMeshingOptions, 'workerPool'> = {},
) =>
  Effect.gen(function* () {
    const store = daylightStore(resident)
    const options: ChunkStoreMeshingOptions = {
      ...pool,
      cameraChunk: () => chunkCoord(cameraDistance, 0),
      renderDistance: RENDER_DISTANCE,
    }
    const mesh = yield* makeChunkStoreMesher(store, KERNEL_MESH_CONFIG, options)(COORD)
    const quads: ReadonlyArray<MeshQuad> = [...(mesh ?? [])]
    const color = yield* makeChunkStoreLightColor(store, COORD, quads)
    return { lod: mesh?.info?.lod, quads, unlit: quads.filter((quad) => color(quad)[1] === 0) }
  })

describe('light on simplified terrain', () => {
  for (const { cameraDistance, lod } of LOD_CASES) {
    for (const [path, pool] of [['local', {}], ['worker', { workerPool: structuredCloneWorkerPool }]] as const) {
      it.effect(`REGRESSION: LOD ${lod} meshed by the ${path} path keeps every sunlit face lit`, () =>
        Effect.gen(function* () {
          const meshed = yield* meshAt(steppedChunk(), cameraDistance, pool)

          expect(meshed.lod).toBe(lod)
          expect(new Set(meshed.quads.map(({ direction }) => direction)).size).toBe(6)
          expect(meshed.unlit).toStrictEqual([])
        }),
      )
    }
  }

  it.effect('simplification still reduces the quad count', () =>
    Effect.gen(function* () {
      const [finest, middle, coarsest] = yield* Effect.forEach(LOD_CASES, ({ cameraDistance }) =>
        Effect.map(meshAt(steppedChunk(), cameraDistance), ({ quads }) => quads.length))

      expect(middle).toBeLessThan(finest ?? 0)
      expect(coarsest).toBeLessThan(middle ?? 0)
    }),
  )
})
