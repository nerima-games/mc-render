/**
 * Closes the seams between merged cube quads.
 *
 * The corner of one quad can lie inside the edge of another. A rasteriser
 * rounds those two edges separately, so a pixel between them can belong to
 * neither and shows the sky. Here every such point becomes a vertex of both
 * quads, which leaves the covered area, shade and texture as they were.
 *
 * A chunk cannot see how its neighbour was merged. An edge on the chunk border
 * therefore takes a vertex at every block, and the neighbour does the same.
 */
import { CHUNK_HEIGHT, CHUNK_SIZE } from '@nerima-games/mc-meshing'
import {
  COLOR_COMPONENTS,
  type ChunkGeometryBuffers,
  FLUID_DIRECTION_COMPONENTS,
  type MeshQuad,
  NORMAL_COMPONENTS,
  type QuadVertex,
  VERTICES_PER_QUAD,
  quadCorners,
  quadUvExtent,
} from './chunk-geometry.js'
import type { ChunkCoord } from '@nerima-games/mc-kernel'

type Pair = readonly [number, number]
/** An edge of a quad: where its texture coordinates start, and how they change per block. */
type Edge = { readonly from: QuadVertex; readonly to: QuadVertex; readonly uv: Pair; readonly uvStep: Pair }
/** The vertices added inside one edge. Their indices are consecutive, from corner to corner. */
type Added = { readonly first: number; readonly count: number }

type Output = {
  /** The index the first added vertex gets. */
  readonly firstAdded: number
  /** The first corner of the quad each added vertex belongs to. */
  readonly bases: Array<number>
  readonly indices: Array<number>
  readonly positions: Array<number>
  readonly uvs: Array<number>
}

type SeamContext = { readonly marks: Uint8Array; readonly origin: Pair; readonly output: Output }

const NONE = 0
const ONE = 1
const CORNER_1 = 1
const CORNER_2 = 2
const CORNER_3 = 3
const ALONG_U: Pair = [ONE, NONE]
const ALONG_V: Pair = [NONE, ONE]
const AGAINST_U: Pair = [-ONE, NONE]
const AGAINST_V: Pair = [NONE, -ONE]

/** Lattice points along a horizontal and the vertical side of a chunk. */
const SIDE_POINTS = CHUNK_SIZE + ONE
const COLUMN_POINTS = CHUNK_HEIGHT + ONE

const latticeIndex = ([x, y, z]: QuadVertex): number => (x * SIDE_POINTS + z) * COLUMN_POINTS + y

const markCorners = (layers: ReadonlyArray<ReadonlyArray<MeshQuad>>): Uint8Array => {
  const marks = new Uint8Array(SIDE_POINTS * SIDE_POINTS * COLUMN_POINTS)
  for (const quads of layers) {
    for (const quad of quads) {
      for (const corner of quadCorners(quad, NONE, NONE)) {
        marks[latticeIndex(corner)] = ONE
      }
    }
  }
  return marks
}

const isBorder = (from: number, to: number): boolean => from === to && (from === NONE || from === CHUNK_SIZE)

const isBorderEdge = ([fromX, , fromZ]: QuadVertex, [toX, , toZ]: QuadVertex): boolean =>
  isBorder(fromX, toX) || isBorder(fromZ, toZ)

const difference = ([fromX, fromY, fromZ]: QuadVertex, [toX, toY, toZ]: QuadVertex): QuadVertex =>
  [toX - fromX, toY - fromY, toZ - fromZ]

const blocksAlong = ([dx, dy, dz]: QuadVertex): number => Math.abs(dx + dy + dz)

const pointAlong = ([x, y, z]: QuadVertex, [dx, dy, dz]: QuadVertex, step: number): QuadVertex =>
  [x + Math.sign(dx) * step, y + Math.sign(dy) * step, z + Math.sign(dz) * step]

const pushPoint = ({ origin: [originX, originZ], output }: SeamContext, base: number, [x, y, z]: QuadVertex): void => {
  output.bases.push(base)
  output.positions.push(x + originX, y, z + originZ)
}

const addPoints = (context: SeamContext, base: number, { from, to, uv: [u, v], uvStep: [du, dv] }: Edge): Added => {
  const { marks, output } = context
  const first = output.firstAdded + output.bases.length
  const along = difference(from, to)
  const everyBlock = isBorderEdge(from, to)
  for (let step = ONE; step < blocksAlong(along); step += ONE) {
    const point = pointAlong(from, along, step)
    if (everyBlock || marks[latticeIndex(point)] === ONE) {
      pushPoint(context, base, point)
      output.uvs.push(u + du * step, v + dv * step)
    }
  }
  return { count: output.firstAdded + output.bases.length - first, first }
}

type Chain = { readonly start: number; readonly added: Added; readonly end: number }

/** Triangles from `apex` to every step of the chain. */
const addFan = (indices: Array<number>, apex: number, { start, added, end }: Chain): void => {
  let previous = start
  for (let vertex = added.first; vertex < added.first + added.count; vertex += ONE) {
    indices.push(previous, vertex, apex)
    previous = vertex
  }
  indices.push(previous, end, apex)
}

/** Triangles over corners `start`, `turn` and `end` that use every vertex added between them. */
const addHalf = (
  indices: Array<number>,
  [start, turn, end]: readonly [number, number, number],
  [toTurn, toEnd]: readonly [Added, Added],
): void => {
  if (toEnd.count === NONE) {
    addFan(indices, end, { added: toTurn, end: turn, start })
    return
  }
  addFan(indices, toEnd.first, { added: toTurn, end: turn, start })
  addFan(indices, start, { added: { count: toEnd.count - ONE, first: toEnd.first + ONE }, end, start: toEnd.first })
}

const addQuad = (context: SeamContext, base: number, quad: MeshQuad): void => {
  const { indices } = context.output
  if (quad.width === ONE && quad.height === ONE) {
    indices.push(base, base + CORNER_1, base + CORNER_2, base, base + CORNER_2, base + CORNER_3)
    return
  }
  const [corner0, corner1, corner2, corner3] = quadCorners(quad, NONE, NONE)
  const [uExtent, vExtent] = quadUvExtent(quad)
  addHalf(indices, [base, base + CORNER_1, base + CORNER_2], [
    addPoints(context, base, { from: corner0, to: corner1, uv: [NONE, NONE], uvStep: ALONG_V }),
    addPoints(context, base, { from: corner1, to: corner2, uv: [NONE, vExtent], uvStep: ALONG_U }),
  ])
  addHalf(indices, [base + CORNER_2, base + CORNER_3, base], [
    addPoints(context, base, { from: corner2, to: corner3, uv: [uExtent, vExtent], uvStep: AGAINST_V }),
    addPoints(context, base, { from: corner3, to: corner0, uv: [uExtent, NONE], uvStep: AGAINST_U }),
  ])
}

const append = (source: Float32Array, values: ReadonlyArray<number>): Float32Array => {
  const extended = new Float32Array(source.length + values.length)
  extended.set(source)
  extended.set(values, source.length)
  return extended
}

const lengthen = (source: Float32Array, length: number): Float32Array => {
  const extended = new Float32Array(length)
  extended.set(source)
  return extended
}

const lengthenColors = (source: Uint8Array, length: number): Uint8Array => {
  const extended = new Uint8Array(length)
  extended.set(source)
  return extended
}

/** Give the added vertices the value their quad has at its first corner. */
const repeatPerQuad = <Values extends Float32Array | Uint8Array>(
  values: Values,
  components: number,
  { bases, firstAdded }: Output,
): Values => {
  let vertex = firstAdded
  for (const base of bases) {
    values.copyWithin(vertex * components, base * components, (base + ONE) * components)
    vertex += ONE
  }
  return values
}

const extendGeometry = (geometry: ChunkGeometryBuffers, output: Output): ChunkGeometryBuffers => {
  const vertexCount = geometry.vertexCount + output.bases.length
  return {
    animationKinds: repeatPerQuad(lengthen(geometry.animationKinds, vertexCount), ONE, output),
    colors: repeatPerQuad(lengthenColors(geometry.colors, vertexCount * COLOR_COMPONENTS), COLOR_COMPONENTS, output),
    fluidDirections: lengthen(geometry.fluidDirections, vertexCount * FLUID_DIRECTION_COMPONENTS),
    fluidFalling: lengthen(geometry.fluidFalling, vertexCount),
    indexCount: output.indices.length,
    indices: Uint32Array.from(output.indices),
    normals: repeatPerQuad(lengthen(geometry.normals, vertexCount * NORMAL_COMPONENTS), NORMAL_COMPONENTS, output),
    positions: append(geometry.positions, output.positions),
    quadCount: geometry.quadCount,
    tileIndices: repeatPerQuad(lengthen(geometry.tileIndices, vertexCount), ONE, output),
    uvs: append(geometry.uvs, output.uvs),
    vertexCount,
  }
}

const closeSeams = (
  geometry: ChunkGeometryBuffers,
  quads: ReadonlyArray<MeshQuad>,
  { marks, origin }: Omit<SeamContext, 'output'>,
): ChunkGeometryBuffers => {
  const output: Output = { bases: [], firstAdded: geometry.vertexCount, indices: [], positions: [], uvs: [] }
  const context: SeamContext = { marks, origin, output }
  let base = NONE
  for (const quad of quads) {
    addQuad(context, base, quad)
    base += VERTICES_PER_QUAD
  }
  if (output.bases.length === NONE) {
    return geometry
  }
  return extendGeometry(geometry, output)
}

/** Closes the seams in the geometry `buildChunkGeometry` made from `quads`. */
export type SeamCloser = (quads: ReadonlyArray<MeshQuad>, geometry: ChunkGeometryBuffers) => ChunkGeometryBuffers

export const KEEP_SEAMS: SeamCloser = (_quads, geometry) => geometry

/** `layers` are all the cube quads of the chunk: a corner in one layer can lie on an edge in another. */
export const seamCloserFor = (
  layers: ReadonlyArray<ReadonlyArray<MeshQuad>>,
  { cx, cz }: ChunkCoord,
): SeamCloser => {
  const context = { marks: markCorners(layers), origin: [cx * CHUNK_SIZE, cz * CHUNK_SIZE] } as const
  return (quads, geometry) => closeSeams(geometry, quads, context)
}
