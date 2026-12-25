/**
 * No pixel of a closed surface may show what is behind it.
 *
 * A merged quad has vertices only at its four corners. Where the corner of one
 * quad lies inside the edge of another, the two edges are rounded to the
 * rasteriser's grid separately and a pixel between them can belong to neither.
 *
 * Every test draws the buffers `syncWorld` hands to the renderer. The picture
 * tests use a floor that fills the whole view, so every open pixel is a seam.
 */
import { describe, expect, it } from '@effect/vitest'
import {
  BlockAxis,
  type BlockType,
  type ChunkCoord,
  BlockId,
  LocalAxis,
  RenderDistanceChunks,
  blockIdOf,
} from '@nerima-games/mc-kernel'
import type { Chunk } from '@nerima-games/mc-worldgen'
import { emptyBlocks, setBlockAt } from '@nerima-games/mc-worldgen/testing'
import { Effect, Option } from 'effect'
import * as FastCheck from 'fast-check'
import {
  type ChunkStoreMeshingOptions,
  KERNEL_MESH_CONFIG,
  type MeshingChunkStore,
  blockNameFromKernel,
  makeChunkStoreMesher,
} from '../src/application/chunk-store-mesher.js'
import type { ChunkGeometryUpdate, WorldRenderer } from '../src/application/world-renderer.js'
import { type ChunkMesh, type ChunkMesher, type SyncOptions, syncWorld } from '../src/application/world-sync.js'
import { quadTileForLookup } from '../src/domain/block-texture-map.js'
import { type ChunkGeometryBuffers, type MeshQuad, buildChunkGeometry, totalQuadArea } from '../src/domain/chunk-geometry.js'
import { chunkCoord } from './support/kernel-brands.js'
import { type Camera, type Corner, type Triangle, openPixels } from './support/software-raster.js'

const DEGREE = Math.PI / 180

/** Above the corner where four chunks meet, so both kinds of chunk border cross the picture. */
const CAMERAS: ReadonlyArray<Camera> = Array.from({ length: 24 }, (_, index) => ({
  eye: [15 + (index % 5) * 0.43, 3.1 + (index % 7) * 0.37, 15 + (index % 3) * 0.71],
  pitch: (-90 + (index % 4) * 3) * DEGREE,
  yaw: index * 17 * DEGREE,
}))
const CLOSED = CAMERAS.map(() => 0)

const idOf = (name: BlockType): BlockId => BlockId(Option.getOrThrow(blockIdOf(name)))
const keyOf = ({ cx, cz }: ChunkCoord): string => `${cx},${cz}`

const makeWorld = (coords: ReadonlyArray<ChunkCoord>) => {
  const chunks = new Map(coords.map((coord): [string, Chunk] => [keyOf(coord), {
    biomes: Array.from({ length: 256 }, () => 'PLAINS' as const),
    blocks: emptyBlocks(),
    coord,
  }]))
  const place = (x: number, y: number, z: number, name: BlockType): void => {
    const chunk = chunks.get(keyOf(chunkCoord(Math.floor(x / 16), Math.floor(z / 16))))
    if (chunk !== undefined) {
      setBlockAt(chunk.blocks, LocalAxis(x & 15), BlockAxis(y), LocalAxis(z & 15), idOf(name))
    }
  }
  const store: MeshingChunkStore = {
    neighbours: ({ cx, cz }) => Effect.sync(() => {
      const sides = { xNeg: [-1, 0], xPos: [1, 0], zNeg: [0, -1], zPos: [0, 1] } as const
      return Object.fromEntries(Object.entries(sides)
        .map(([side, [dx, dz]]) => [side, chunks.get(keyOf(chunkCoord(cx + dx, cz + dz)))] as const)
        .filter(([, neighbour]) => neighbour !== undefined))
    }),
    peek: (coord) => Effect.succeed(chunks.get(keyOf(coord))),
  }
  return { coords, place, store }
}

const makeFloor = () => {
  const world = makeWorld([chunkCoord(0, 0), chunkCoord(1, 0), chunkCoord(0, 1), chunkCoord(1, 1)])
  for (let x = 0; x < 32; x += 1) {
    for (let z = 0; z < 32; z += 1) {
      world.place(x, 0, z, 'stone')
      if ((x * 3 + z * 5) % 13 === 0) {
        world.place(x, 0, z, 'oak_leaves')
      }
      if ((x * 7 + z * 5) % 11 === 0) {
        world.place(x, 0, z, 'dirt')
      }
    }
  }
  return world
}

type Synced = { readonly mesh: ChunkMesh; readonly update: ChunkGeometryUpdate }

/** What one `syncWorld` pass sends to the renderer, next to the mesh each update came from. */
const sync = (
  mesher: ChunkMesher,
  coords: ReadonlyArray<ChunkCoord>,
  options: SyncOptions = { tileLookup: quadTileForLookup(blockNameFromKernel) },
) =>
  Effect.gen(function* () {
    const meshes = new Map<string, ChunkMesh>()
    const synced: Array<Synced> = []
    const renderer = {
      removeChunk: () => Effect.void,
      setChunks: (updates: ReadonlyArray<ChunkGeometryUpdate>) => Effect.sync(() => {
        for (const update of updates) {
          synced.push({ mesh: meshes.get(update.key)!, update })
        }
      }),
    } as unknown as WorldRenderer
    const recording: ChunkMesher = (coord) => Effect.tap(mesher(coord), (mesh) => Effect.sync(() => {
      if (mesh !== undefined) {
        meshes.set(keyOf(coord), mesh)
      }
    }))
    const report = yield* syncWorld(renderer, { drain: Effect.succeed({ changed: coords, removed: [] }) }, recording, options)
    expect(report).toStrictEqual({ deferred: 0, meshed: coords.length, removed: 0 })
    return synced
  })

const mesherFor = (store: MeshingChunkStore, options: ChunkStoreMeshingOptions = {}): ChunkMesher =>
  makeChunkStoreMesher(store, KERNEL_MESH_CONFIG, options)

const vector = (values: Float32Array, vertex: number): Corner =>
  [values[vertex * 3]!, values[vertex * 3 + 1]!, values[vertex * 3 + 2]!]

const trianglesOf = ({ indices, normals, positions }: ChunkGeometryBuffers) =>
  Array.from({ length: indices.length / 3 }, (_, triangle) => {
    const [a, b, c] = indices.subarray(triangle * 3, triangle * 3 + 3)
    const corners: Triangle = [vector(positions, a!), vector(positions, b!), vector(positions, c!)]
    return { corners, normal: vector(normals, a!) }
  })

const solidParts = ({ buffers, cutoutBuffers }: ChunkGeometryUpdate): ReadonlyArray<ChunkGeometryBuffers> =>
  [buffers, cutoutBuffers].filter((part) => part !== undefined)

/** Only the top of the floor: with the underside left in, a seam could show it instead of nothing. */
const floorTop = (parts: ReadonlyArray<ChunkGeometryBuffers>): ReadonlyArray<Triangle> =>
  parts.flatMap(trianglesOf).filter(({ normal }) => normal[1] === 1).map(({ corners }) => corners)

const unitQuads = (quads: ReadonlyArray<MeshQuad>): ReadonlyArray<MeshQuad> =>
  quads.filter(({ direction }) => direction === 'yPos').flatMap((quad) =>
    Array.from({ length: quad.width * quad.height }, (_, cell) => ({
      ...quad,
      height: 1,
      lx: quad.lx + (cell % quad.width),
      lz: quad.lz + Math.floor(cell / quad.width),
      width: 1,
    })))

const countOpen = (triangles: ReadonlyArray<Triangle>, subpixelBits: number): ReadonlyArray<number> =>
  CAMERAS.map((camera) => openPixels(triangles, camera, subpixelBits))

describe('seams between merged quads', () => {
  for (const subpixelBits of [4, 8]) {
    it.effect(`leaves no pixel of a floor open across four chunks at ${subpixelBits} subpixel bits`, () =>
      Effect.gen(function* () {
        const { coords, store } = makeFloor()
        const synced = yield* sync(mesherFor(store), coords)

        const units = synced.map(({ mesh }) => unitQuads(mesh))
        const unmerged = units.map((quads, at) => buildChunkGeometry(quads, coords[at]!.cx * 16, coords[at]!.cz * 16))
        expect(countOpen(floorTop(unmerged), subpixelBits)).toStrictEqual(CLOSED)

        expect(synced.every(({ mesh }, at) =>
          mesh.filter(({ direction }) => direction === 'yPos').length < units[at]!.length)).toBe(true)
        expect(countOpen(floorTop(synced.flatMap(({ update }) => solidParts(update))), subpixelBits)).toStrictEqual(CLOSED)
      }))

    it.effect(`stays closed after a partial re-mesh at ${subpixelBits} subpixel bits`, () =>
      Effect.gen(function* () {
        const { coords, place, store } = makeFloor()
        const mesher = mesherFor(store, { partialRemesh: true })
        yield* sync(mesher, coords)

        for (const [x, z] of [[13, 14], [15, 17], [17, 15], [18, 18]] as const) {
          place(x, 0, z, 'sand')
        }
        const synced = yield* sync(mesher, coords)

        expect(synced.map(({ mesh }) => mesh.info?.remesh.kind)).toStrictEqual(coords.map(() => 'partial'))
        expect(countOpen(floorTop(synced.flatMap(({ update }) => solidParts(update))), subpixelBits)).toStrictEqual(CLOSED)
      }))
  }
})

const PALETTE: ReadonlyArray<BlockType> = ['air', 'stone', 'dirt', 'sand', 'oak_leaves', 'water']
type Placement = [x: number, y: number, z: number, name: BlockType]
const placements = FastCheck.array(
  FastCheck.tuple(
    FastCheck.integer({ max: 21, min: 10 }),
    FastCheck.integer({ max: 3, min: 0 }),
    FastCheck.integer({ max: 6, min: 0 }),
    FastCheck.constantFrom(...PALETTE),
  ),
  { maxLength: 60, minLength: 8, size: 'max' },
)
/** Something to merge, for the placements to cut into. */
const SLAB = Array.from({ length: 12 * 7 * 2 }, (_, at) =>
  [10 + (at % 12), 1 + Math.floor(at / 84), Math.floor(at / 12) % 7, 'stone'] satisfies Placement)

const subtract = (a: Corner, b: Corner): Corner => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: Corner, b: Corner): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Corner, b: Corner): Corner =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

const signedArea = ({ corners: [a, b, c], normal }: ReturnType<typeof trianglesOf>[number]): number =>
  dot(cross(subtract(b, a), subtract(c, a)), normal) / 2

/** The vertices strictly inside an axis-aligned edge of some triangle. */
const verticesInsideEdges = (parts: ReadonlyArray<ChunkGeometryBuffers>): ReadonlyArray<string> => {
  const triangles = parts.flatMap(trianglesOf)
  const vertices = new Set(triangles.flatMap(({ corners }) => corners.map(String)))
  return triangles.flatMap(({ corners: [a, b, c] }) => ([[a, b], [b, c], [c, a]] as const).flatMap(([from, to]) => {
    const along = subtract(to, from)
    if (along.filter((component) => component !== 0).length !== 1) {
      return []
    }
    const length = Math.abs(along[0] + along[1] + along[2])
    return Array.from({ length: length - 1 }, (_, step) =>
      String(from.map((component, axis) => component + (along[axis]! / length) * (step + 1))))
      .filter((point) => vertices.has(point))
  }))
}

describe('the vertices added to close a seam', () => {
  it.effect('leave no vertex inside an edge, and cover the same faces once, for arbitrary blocks', () =>
    Effect.promise(() => FastCheck.assert(
      FastCheck.asyncProperty(placements, placements, (before, edits) => Effect.runPromise(Effect.gen(function* () {
        const { coords, place, store } = makeWorld([chunkCoord(0, 0), chunkCoord(1, 0)])
        const mesher = mesherFor(store, { partialRemesh: true })
        for (const block of [...SLAB, ...before]) {
          place(...block)
        }
        const first = yield* sync(mesher, coords)
        for (const block of edits.slice(0, 4)) {
          place(...block)
        }
        for (const synced of [first, yield* sync(mesher, coords)]) {
          const parts = synced.flatMap(({ update }) => solidParts(update))
          expect(verticesInsideEdges(parts)).toStrictEqual([])
          const areas = parts.flatMap(trianglesOf).map(signedArea)
          expect(areas.every((area) => area > 0)).toBe(true)
          expect(areas.reduce((sum, area) => sum + area, 0)).toBe(synced.reduce((sum, { mesh }) =>
            sum + totalQuadArea(mesh.renderLayers!.opaque) + totalQuadArea(mesh.renderLayers!.cutout), 0))
        }
      }))),
      { numRuns: 15, seed: 0x5ea3 },
    )))

  it.effect('continue the texture, shade and tile of the quad they belong to', () =>
    Effect.gen(function* () {
      const wide: MeshQuad = {
        ao: 2, blockId: idOf('stone'), direction: 'yPos', height: 3, lx: 4, lz: 5, role: 'top', width: 4, y: 6,
      }
      const beside: MeshQuad = { ...wide, ao: 0, height: 1, lx: 8, lz: 6, width: 1 }
      const [synced] = yield* sync(() => Effect.succeed([wide, beside]), [chunkCoord(1, 2)], {})
      const { buffers } = synced!.update

      const verticesOf = (shade: number) => Array.from({ length: buffers.vertexCount }, (_, vertex) => vertex)
        .filter((vertex) => buffers.colors[vertex * 3] === shade)
        .map((vertex) => [...vector(buffers.positions, vertex), buffers.uvs[vertex * 2], buffers.uvs[vertex * 2 + 1]])
      expect(verticesOf(153).toSorted()).toStrictEqual([
        [20, 7, 37, 0, 0],
        [20, 7, 40, 0, 3],
        [24, 7, 37, 4, 0],
        [24, 7, 38, 4, 1],
        [24, 7, 39, 4, 2],
        [24, 7, 40, 4, 3],
      ])
      expect(verticesOf(255)).toHaveLength(4)
      expect(trianglesOf(buffers).every(({ normal }) => String(normal) === '0,1,0')).toBe(true)
      expect(buffers).toMatchObject({ indexCount: 18, quadCount: 2, vertexCount: 10 })
      expect(buffers.colors).toHaveLength(30)
      for (const perVertex of [buffers.animationKinds, buffers.fluidFalling, buffers.tileIndices]) {
        expect(perVertex).toHaveLength(10)
      }
      expect(buffers.fluidDirections).toHaveLength(20)
    }))

  for (const [path, options] of [
    ['a fixed tile', {}],
    ['a tile lookup', { tileLookup: quadTileForLookup(blockNameFromKernel) }],
  ] as const) {
    it.effect(`join opaque and cutout quads, and take the corners of transparent ones, with ${path}`, () =>
      Effect.gen(function* () {
        const face = (name: BlockType, at: Partial<MeshQuad>): MeshQuad =>
          ({ ao: 0, blockId: idOf(name), direction: 'yPos', height: 1, lx: 4, lz: 4, role: 'top', width: 1, y: 0, ...at })
        const renderLayers = {
          cutout: [face('oak_leaves', { height: 3, lx: 6 })],
          opaque: [face('stone', { height: 3, width: 2 }), face('dirt', { lx: 7, lz: 5 })],
          transparentSolid: [face('glass', { lx: 4, lz: 7 })],
          water: [],
        }
        const mesh = Object.assign([...renderLayers.cutout, ...renderLayers.opaque, ...renderLayers.transparentSolid], { renderLayers })
        const [synced] = yield* sync(() => Effect.succeed(mesh), [chunkCoord(0, 0)], options)
        const { buffers, cutoutBuffers, transparentSolidBuffers } = synced!.update

        expect(cutoutBuffers?.vertexCount).toBe(6)
        expect(buffers.vertexCount).toBe(9)
        expect(Array.from({ length: 9 }, (_, vertex) => String(vector(buffers.positions, vertex)))).toContain('5,1,7')
        expect(transparentSolidBuffers?.vertexCount).toBe(4)
      }))
  }

  it.effect('are not added to simplified, transparent or water quads', () =>
    Effect.gen(function* () {
      const { coords, store } = makeFloor()
      const far = yield* sync(
        mesherFor(store, { cameraChunk: () => chunkCoord(100, 0), renderDistance: RenderDistanceChunks(8) }),
        coords,
      )
      for (const { mesh, update } of far) {
        expect(mesh.info?.lod).toBeGreaterThan(0)
        expect(solidParts(update).map(({ vertexCount }) => vertexCount))
          .toStrictEqual(solidParts(update).map(({ quadCount }) => quadCount * 4))
      }

      const long: MeshQuad = {
        ao: 0, blockId: idOf('glass'), direction: 'yPos', height: 16, lx: 0, lz: 0, role: 'top', width: 16, y: 0,
      }
      const renderLayers = { cutout: [], opaque: [], transparentSolid: [long], water: [long] }
      const [near] = yield* sync(() => Effect.succeed(Object.assign([long, long], { renderLayers })), [chunkCoord(0, 0)])
      expect(near!.update.transparentSolidBuffers?.vertexCount).toBe(4)
      expect(near!.update.waterBuffers?.vertexCount).toBe(4)
    }))
})
