import { describe, expect, it } from '@effect/vitest'
import {
  blockIndex,
  CHUNK_HEIGHT,
  CHUNK_SIZE,
  type ChunkView,
  type SpecialBlockQuad,
} from '@nerima-games/mc-meshing'
import { BLOCK_IDS, propertyOfBlockId, type BlockId } from '@nerima-games/mc-kernel'
import { Effect, Result } from 'effect'
import {
  buildBlockShapeGeometry,
  type CrossPlantQuad,
  type GeometryQuad,
  type MeshQuad,
} from '../src/domain/chunk-geometry'
import { BLOCK_SHAPE_BOUNDS, meshBlockShapes } from '../src/domain/block-shapes'
import { quadTileForLookup, quadTileFromResolver } from '../src/domain/block-texture-map'
import {
  isBlockShapeQuad,
  isCrossPlantQuad,
  isSpecialBlockQuad,
  type BlockShapeKind,
  type BlockShapeQuad,
} from '../src/domain/meshing-vocabulary'
import { lightSampleForGeometryQuad } from '../src/domain/voxel-lighting'
import { blockId, chunkCoord } from './support/kernel-brands'

const SHAPE_PLACEMENTS: ReadonlyArray<readonly [BlockShapeKind, number, number, number, number]> = [
  ['slab', 4, 20, 4, 101],
  ['pressurePlate', 6, 20, 6, 102],
  ['cactus', 8, 20, 8, 103],
  ['rail', 10, 20, 10, 104],
  ['lilyPad', 12, 20, 12, 105],
]

const chunkWithBlocks = (
  entries: ReadonlyArray<readonly [number, number, number, number]>,
): ChunkView => {
  const blocks = new Uint16Array(CHUNK_SIZE * CHUNK_HEIGHT * CHUNK_SIZE)
  for (const [lx, y, lz, numericId] of entries) {
    blocks[blockIndex(lx, y, lz)] = numericId
  }
  return { blocks, coord: chunkCoord(0, 0), height: CHUNK_HEIGHT }
}

const shapeKindsForPlacements = (): ReadonlyMap<BlockId, BlockShapeKind> =>
  new Map(SHAPE_PLACEMENTS.map(([shape, , , , numericId]) => [blockId(numericId), shape]))

const findBlockId = (predicate: (candidateId: BlockId) => boolean, description: string): BlockId => {
  const foundBlockId = BLOCK_IDS.find(predicate)
  if (foundBlockId === undefined) {
    throw new Error(`mc-kernel must expose ${description}`)
  }
  return foundBlockId
}

const fullOpaqueBlockId = (): BlockId =>
  findBlockId(
    (candidateId) =>
      Result.getOrThrow(propertyOfBlockId(candidateId, 'opacity')) === 'opaque' &&
      Result.getOrThrow(propertyOfBlockId(candidateId, 'collisionShape')) === 'full' &&
      Result.getOrThrow(propertyOfBlockId(candidateId, 'renderKind')) === 'cube',
    'a full opaque cube',
  )

const partialBlockId = (): BlockId =>
  findBlockId((candidateId) => Result.getOrThrow(propertyOfBlockId(candidateId, 'renderKind')) === 'cactus', 'a non-cubic block',)

const crossPlantQuad = (): CrossPlantQuad => ({
  ao: 0,
  blockId: blockId(21),
  nx: 0,
  ny: 0,
  nz: 1,
  role: 'side',
  vertices: [
    [0, 20, 0],
    [0, 21, 0],
    [1, 21, 1],
    [1, 20, 1],
  ],
})

const cubeQuad = (): MeshQuad => ({
  ao: 0,
  blockId: blockId(1),
  direction: 'zNeg',
  height: 1,
  lx: 2,
  lz: 3,
  role: 'side',
  width: 1,
  y: 20,
})

const doorSpecialQuad = (): SpecialBlockQuad => ({
  blockId: blockId(101),
  direction: 'zPos',
  kind: 'door',
  nx: 0,
  ny: 0,
  nz: 1,
  role: 'side',
  vertices: [
    [4, 20, 4],
    [4, 21, 4],
    [4 + 3 / 16, 21, 4],
    [4 + 3 / 16, 20, 4],
  ],
})

describe('block shape meshing', () => {
  it.effect('preserves special face UVs and texture roles for both tile paths', () =>
    Effect.sync(() => {
      const uv = [[0.25, 0.5], [0.75, 0.5], [0.75, 1], [0.25, 1]] as const
      const quad: SpecialBlockQuad = { ...doorSpecialQuad(), uv, textureRole: 'top' }
      const expected = uv.flat()
      const lookup = quadTileForLookup(() => 'end_rod')
      const top = Result.getOrThrow(lookup(quad))
      expect(top).not.toBe(Result.getOrThrow(lookup({ ...quad, textureRole: 'side' })))
      const tileByRole = quadTileFromResolver((_id, role, ..._textureStage) => lookup({ ...quad, textureRole: role }))
      const missingRole = { ...quad }
      Reflect.set(missingRole, 'textureRole', undefined)
      expect(Result.getOrThrow(tileByRole(missingRole))).toBe(Result.getOrThrow(lookup({ ...quad, textureRole: 'side' })))
      const direct = buildBlockShapeGeometry([quad], 0, 0, undefined, (face) => Result.getOrThrow(lookup(face)))
      const resolved = Result.getOrThrow(buildBlockShapeGeometry([quad], 0, 0, undefined, { resolve: tileByRole }))
      expect([...direct.uvs]).toEqual(expected)
      expect([...resolved.uvs]).toEqual(expected)
      expect([...direct.tileIndices]).toEqual([...resolved.tileIndices])
      expect([...resolved.tileIndices]).toEqual([top, top, top, top])
      const fallback = buildBlockShapeGeometry([doorSpecialQuad()])
      expect([...fallback.uvs]).not.toEqual(expected)
    }),
  )

  it.effect('carries redstone power into rendered geometry', () =>
    Effect.sync(() => {
      const tile = quadTileForLookup(() => 'redstone_wire')
      const quad = { ...doorSpecialQuad(), kind: 'redstoneWire' as const }
      const geometryFor = (power: 0 | 15) => buildBlockShapeGeometry(
        [{ ...quad, blockState: { power } }], 0, 0, undefined,
        (value) => Result.getOrThrow(tile(value)),
      )
      expect(geometryFor(0)).not.toStrictEqual(geometryFor(15))
      const indices = Array.from({ length: 16 }, (_, power) =>
        Result.getOrThrow(tile({ ...quad, blockState: { power: power as 0 } })),
      )
      expect(new Set(indices).size).toBe(16)
      expect(tile(quad)).toStrictEqual(tile({ ...quad, blockState: { power: 0 } }))
      for (const invalidPower of [-1, 16, 0.5, 'length', null]) {
        const blockState: { power: 0 } = { power: 0 }
        Reflect.set(blockState, 'power', invalidPower)
        expect(Result.isFailure(tile({ ...quad, blockState }))).toBe(true)
      }
    }),
  )

  it.effect('emits all configured shape kinds with every visible face', () =>
    Effect.sync(() => {
      const chunk = chunkWithBlocks(SHAPE_PLACEMENTS.map(([, lx, y, lz, numericId]) => [lx, y, lz, numericId]))
      const quads = meshBlockShapes(chunk, {}, shapeKindsForPlacements())

      expect(quads).toHaveLength(SHAPE_PLACEMENTS.length * 6)
      expect(new Set(quads.map(({ shape }) => shape))).toEqual(
        new Set(SHAPE_PLACEMENTS.map(([shape]) => shape)),
      )
      expect(new Set(quads.map(({ direction }) => direction))).toEqual(
        new Set(['xPos', 'xNeg', 'yPos', 'yNeg', 'zPos', 'zNeg']),
      )
      expect(BLOCK_SHAPE_BOUNDS.slab.maxY).toBe(0.5)
      expect(BLOCK_SHAPE_BOUNDS.lilyPad.maxY).toBe(1 / 64)
      for (const quad of quads) {
        expect(quad.vertices).toHaveLength(4)
        expect(quad.width).toBeGreaterThan(0)
        expect(quad.height).toBeGreaterThan(0)
      }
    }),
  )

  it.effect('returns no work for an empty shape map', () =>
    Effect.sync(() => {
      const chunk = chunkWithBlocks([[4, 20, 4, 101]])
      expect(meshBlockShapes(chunk, {}, new Map())).toStrictEqual([])
    }),
  )

  it.effect('treats missing block storage entries as air', () =>
    Effect.sync(() => {
      const incompleteChunk: ChunkView = { blocks: new Uint16Array(0), coord: chunkCoord(0, 0), height: CHUNK_HEIGHT }

      expect(
        meshBlockShapes(incompleteChunk, {}, new Map<BlockId, BlockShapeKind>([[blockId(101), 'slab']])),
      ).toStrictEqual([])
    }),
  )

  it.effect('culls a boundary face only against a full opaque cube', () =>
    Effect.sync(() => {
      const shapeId = blockId(201)
      const shapeKinds = new Map<BlockId, BlockShapeKind>([[shapeId, 'slab']])
      const center = chunkWithBlocks([[0, 20, 0, shapeId]])
      const fullNeighbour = chunkWithBlocks([[15, 20, 0, fullOpaqueBlockId()]])
      const partialNeighbour = chunkWithBlocks([[15, 20, 0, partialBlockId()]])

      const culled = meshBlockShapes(center, { xNeg: fullNeighbour }, shapeKinds)
      const transparent = meshBlockShapes(center, { xNeg: partialNeighbour }, shapeKinds)
      const uncovered = meshBlockShapes(center, {}, shapeKinds)

      expect(culled).toHaveLength(5)
      expect(culled.some(({ direction }) => direction === 'xNeg')).toBe(false)
      expect(transparent).toHaveLength(6)
      expect(uncovered).toHaveLength(6)
    }),
  )
})

describe('block shape geometry and lighting', () => {
  it.effect('builds single-sided explicit vertices and samples their centre', () =>
    Effect.sync(() => {
      const chunk = chunkWithBlocks([[4, 20, 4, 101]])
      const shapeKinds = new Map<BlockId, BlockShapeKind>([[blockId(101), 'slab']])
      const quads = meshBlockShapes(chunk, {}, shapeKinds)
      const top = quads.find(({ direction }) => direction === 'yPos')
      if (top === undefined) {
        throw new Error('expected a top slab face')
      }

      const built = buildBlockShapeGeometry([top], 10, -3, () => [7, 8, 9], () => 12)
      expect(buildBlockShapeGeometry([])).toBe(buildBlockShapeGeometry([]))
      expect(built.quadCount).toBe(1)
      expect(built.vertexCount).toBe(4)
      expect(built.indexCount).toBe(6)
      expect([...built.positions]).toStrictEqual([
        14,
        20.5,
        1,
        14,
        20.5,
        2,
        15,
        20.5,
        2,
        15,
        20.5,
        1,
      ])
      expect([...built.normals]).toStrictEqual([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0])
      expect([...built.colors]).toStrictEqual([7, 8, 9, 7, 8, 9, 7, 8, 9, 7, 8, 9])
      expect([...built.tileIndices]).toStrictEqual([12, 12, 12, 12])
      expect([...built.uvs]).toStrictEqual([0, 0, 0, 1, 1, 1, 1, 0])
      expect([...built.indices]).toStrictEqual([0, 1, 2, 0, 2, 3])
      expect(lightSampleForGeometryQuad(top)).toStrictEqual({
        direction: 'yPos',
        point: [4.5, 20.5, 4.5],
      })
    }),
  )

  it.effect('distinguishes explicit shape, plant, and cube quads', () =>
    Effect.sync(() => {
      const shape: BlockShapeQuad = {
        ao: 0,
        blockId: blockId(101),
        direction: 'xPos',
        height: 1,
        lx: 0,
        lz: 0,
        role: 'side',
        shape: 'slab',
        vertices: [
          [1, 0, 0],
          [1, 1, 0],
          [1, 1, 1],
          [1, 0, 1],
        ],
        width: 1,
        y: 0,
      }
      const cross = crossPlantQuad()
      const cube = cubeQuad()
      const special = doorSpecialQuad()
      const geometry: ReadonlyArray<GeometryQuad> = [shape, cross, cube, special]

      expect(geometry.filter(isBlockShapeQuad)).toHaveLength(1)
      expect(geometry.filter(isCrossPlantQuad)).toHaveLength(1)
      expect(geometry.filter(isSpecialBlockQuad)).toHaveLength(1)
      expect(isBlockShapeQuad(cube)).toBe(false)
      expect(isCrossPlantQuad(shape)).toBe(false)
      expect(isSpecialBlockQuad(shape)).toBe(false)
      expect(lightSampleForGeometryQuad(cross)).toStrictEqual({
        direction: 'yPos',
        point: [0.5, 20.5, 0.5],
      })
      expect(lightSampleForGeometryQuad(cube)).toStrictEqual({
        direction: 'zNeg',
        point: [2.5, 20.5, 2],
      })
      const specialGeometry = buildBlockShapeGeometry([special], 10, -3, () => [7, 8, 9], () => 12)
      expect([...specialGeometry.positions]).toStrictEqual([
        14, 20, 1,
        14, 21, 1,
        14 + 3 / 16, 21, 1,
        14 + 3 / 16, 20, 1,
      ])
      expect([...specialGeometry.uvs]).toStrictEqual([0, 0, 0, 1, 3 / 16, 1, 3 / 16, 0])
    }),
  )
})
