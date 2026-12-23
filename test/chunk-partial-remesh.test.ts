import { describe, expect, it } from '@effect/vitest'
import { BlockAxis, BlockId, LocalAxis, blockIdOf, encodeBlockState, type BlockType } from '@nerima-games/mc-kernel'
import { meshChunk, type ChunkView, type MeshLayers } from '@nerima-games/mc-meshing'
import { emptyBlocks, setBlockAt } from '@nerima-games/mc-worldgen/testing'
import { Option, Result } from 'effect'
import * as FastCheck from 'fast-check'
import { makePartialRemeshCache, type RemeshInput } from '../src/application/chunk-partial-remesh.js'
import { KERNEL_MESH_CONFIG } from '../src/application/chunk-store-mesher.js'
import { chunkCoord } from './support/kernel-brands.js'

type Edit = readonly [lx: number, y: number, lz: number, block: BlockType]
type Side = 'xNeg' | 'xPos' | 'zNeg' | 'zPos'

const ORIGIN = chunkCoord(0, 0)
const PALETTE: ReadonlyArray<BlockType> = ['air', 'stone', 'dirt', 'glass', 'water', 'lava', 'oak_leaves', 'dandelion', 'torch', 'rail']
const SIDE_OFFSETS: Readonly<Record<Side, readonly [number, number]>> = {
  xNeg: [-1, 0], xPos: [1, 0], zNeg: [0, -1], zPos: [0, 1],
}

const view = (cx: number, cz: number, edits: ReadonlyArray<Edit>): ChunkView => {
  const blocks = emptyBlocks()
  for (const [lx, y, lz, block] of edits) {
    setBlockAt(blocks, LocalAxis(lx), BlockAxis(y), LocalAxis(lz), BlockId(Option.getOrThrow(blockIdOf(block))))
  }
  return { blocks, coord: chunkCoord(cx, cz), height: 256 }
}

type World = Readonly<{ own: ReadonlyArray<Edit>; sides: Readonly<Partial<Record<Side, ReadonlyArray<Edit>>>> }>

const inputOf = ({ own, sides }: World): RemeshInput => ({
  chunk: view(0, 0, own),
  neighbours: Object.fromEntries(Object.entries(sides).map(([side, edits]) => {
    const [cx, cz] = SIDE_OFFSETS[side as Side]
    return [side, view(cx, cz, edits)]
  })),
})

const unitFaces = (quads: MeshLayers['opaque']): ReadonlyArray<string> => quads.flatMap((quad) => {
  const cells: Array<string> = []
  for (let across = 0; across < quad.width; across += 1) {
    for (let along = 0; along < quad.height; along += 1) {
      let [lx, y, lz] = [quad.lx, quad.y, quad.lz]
      if (quad.direction === 'xPos' || quad.direction === 'xNeg') {
        y += across
        lz += along
      } else if (quad.direction === 'yPos' || quad.direction === 'yNeg') {
        lx += across
        lz += along
      } else {
        lx += across
        y += along
      }
      cells.push(JSON.stringify([quad.direction, lx, y, lz, quad.blockId, quad.ao, quad.light]))
    }
  }
  return cells
}).toSorted()

/** Geometry independent of how greedy meshing happened to group it. */
const canonical = (layers: MeshLayers) => ({
  crossPlants: layers.crossPlants.map((quad) => JSON.stringify(quad)).toSorted(),
  fluids: layers.fluids.map((quad) => JSON.stringify(quad)).toSorted(),
  opaque: unitFaces(layers.opaque),
  specialBlocks: layers.specialBlocks.map((quad) => JSON.stringify(quad)).toSorted(),
  transparentSolid: unitFaces(layers.transparentSolid),
  water: unitFaces(layers.water),
})

const full = (input: RemeshInput): MeshLayers =>
  Result.getOrThrow(meshChunk(input.chunk, input.neighbours, KERNEL_MESH_CONFIG))

const partialAfter = (before: World, after: World) => {
  const cache = makePartialRemeshCache()
  const previous = inputOf(before)
  cache.remember(ORIGIN, previous, full(previous))
  return Result.getOrThrow(cache.remesh(ORIGIN, inputOf(after), KERNEL_MESH_CONFIG))
}

// Few distinct columns and heights, so edits interact and reach neighbours.
const editArbitrary = (lx: FastCheck.Arbitrary<number>, lz: FastCheck.Arbitrary<number>) => FastCheck.tuple(
  lx,
  FastCheck.integer({ max: 4, min: 0 }),
  lz,
  FastCheck.constantFrom(...PALETTE),
)
// Both edges of the chunk, so every neighbour border is next to some edit.
const near = FastCheck.constantFrom(0, 1, 2, 3, 12, 13, 14, 15)
const ownEdits = FastCheck.array(editArbitrary(near, near), { maxLength: 60 })
const worldArbitrary = FastCheck.record({
  own: ownEdits,
  sides: FastCheck.record({
    xNeg: FastCheck.array(editArbitrary(FastCheck.constant(15), near), { maxLength: 10 }),
    xPos: FastCheck.array(editArbitrary(FastCheck.constant(0), near), { maxLength: 10 }),
    zPos: FastCheck.array(editArbitrary(near, FastCheck.constant(0)), { maxLength: 10 }),
    zNeg: FastCheck.array(editArbitrary(near, FastCheck.constant(15)), { maxLength: 10 }),
  }),
})

describe('partial chunk re-meshing', () => {
  it('produces the same faces as a full mesh after arbitrary edits', () => {
    FastCheck.assert(
      FastCheck.property(worldArbitrary, worldArbitrary, (before, change) => {
        const after: World = {
          own: [...before.own, ...change.own.slice(0, 4)],
          sides: {
            xNeg: [...(before.sides.xNeg ?? []), ...(change.sides.xNeg ?? []).slice(0, 2)],
            xPos: [...(before.sides.xPos ?? []), ...(change.sides.xPos ?? []).slice(0, 2)],
            zNeg: [...(before.sides.zNeg ?? []), ...(change.sides.zNeg ?? []).slice(0, 2)],
            zPos: [...(before.sides.zPos ?? []), ...(change.sides.zPos ?? []).slice(0, 2)],
          },
        }
        const partial = partialAfter(before, after)
        expect(partial).toBeDefined()
        expect(canonical(partial!.layers)).toStrictEqual(canonical(full(inputOf(after))))
      }),
      { numRuns: 100 },
    )
  })

  it('cuts merged quads that reach past the re-meshed box', () => {
    const span = [4, 5, 6, 7, 8, 9, 10, 11]
    const cube: ReadonlyArray<Edit> = span.flatMap((lx) => span.flatMap((dy) => span.map((lz): Edit =>
      [lx, dy + 20, lz, 'stone'])))
    const faceCentres: ReadonlyArray<Edit> = [
      [3, 27, 7, 'stone'], [12, 27, 7, 'stone'], [7, 23, 7, 'stone'],
      [7, 32, 7, 'stone'], [7, 27, 3, 'stone'], [7, 27, 12, 'stone'],
    ]
    for (const added of faceCentres) {
      const after: World = { own: [...cube, added], sides: {} }
      const partial = partialAfter({ own: cube, sides: {} }, after)
      expect(canonical(partial!.layers)).toStrictEqual(canonical(full(inputOf(after))))
    }
  })

  it('bounds the re-meshed box to one cell around the change', () => {
    const before: World = { own: [[8, 10, 8, 'stone']], sides: {} }
    expect(partialAfter(before, { own: [...before.own, [3, 20, 4, 'stone']], sides: {} })?.region)
      .toStrictEqual({ max: [5, 22, 6], min: [2, 19, 3] })
    expect(partialAfter(before, before)?.region).toStrictEqual({ max: [0, 0, 0], min: [0, 0, 0] })
  })

  it('asks for a full mesh without a previous one, after forgetting, or when the neighbourhood changes', () => {
    const cache = makePartialRemeshCache()
    const alone = inputOf({ own: [[1, 1, 1, 'stone']], sides: {} })
    const remesh = (input: RemeshInput) => Result.getOrThrow(cache.remesh(ORIGIN, input, KERNEL_MESH_CONFIG))
    expect(remesh(alone)).toBeUndefined()
    cache.remember(ORIGIN, alone, full(alone))
    expect(remesh(inputOf({ own: [], sides: { xPos: [] } }))).toBeUndefined()
    cache.forget(ORIGIN)
    expect(remesh(alone)).toBeUndefined()
  })

  it('tracks block states in the chunk and in neighbour borders', () => {
    const door = Option.getOrThrow(blockIdOf('door'))
    const opened = Result.getOrThrow(encodeBlockState(BlockId(door), { open: true }))
    const base = inputOf({ own: [[0, 1, 0, 'door']], sides: { xNeg: [[15, 40, 5, 'door']] } })
    const withStates = (ownState: number, borderState: number): RemeshInput => {
      const stated = (chunk: ChunkView, state: number): ChunkView => ({
        ...chunk,
        blockStates: Uint32Array.from(chunk.blocks, (block) => state * Number(block === door)),
      })
      return {
        chunk: stated(base.chunk, ownState),
        neighbours: { xNeg: stated(base.neighbours.xNeg!, borderState) },
      }
    }
    const regionBetween = (next: RemeshInput) => {
      const cache = makePartialRemeshCache()
      const previous = withStates(0, 0)
      cache.remember(ORIGIN, previous, full(previous))
      return Result.getOrThrow(cache.remesh(ORIGIN, next, KERNEL_MESH_CONFIG))?.region
    }

    expect(opened).not.toBe(0)
    expect(regionBetween(withStates(0, 0))).toStrictEqual({ max: [0, 0, 0], min: [0, 0, 0] })
    expect(regionBetween(withStates(opened, 0))).toStrictEqual({ max: [2, 3, 2], min: [0, 0, 0] })
    expect(regionBetween(withStates(0, opened))).toStrictEqual({ max: [1, 42, 7], min: [0, 39, 4] })
  })
})
