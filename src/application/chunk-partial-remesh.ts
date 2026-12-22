/**
 * Re-mesh only the box around what changed since this chunk was last meshed.
 *
 * Greedy cube quads are clipped to the outside of the box and the inside is
 * meshed again with `meshChunkRegion`. Fluid, plant and special quads carry no
 * owning cell, so the ones to drop are found by meshing the same box from the
 * previous blocks. Only the blocks within one cell of the chunk are retained:
 * face visibility, ambient occlusion and fluid corners read no further.
 */
import {
  CHUNK_SIZE,
  type ChunkNeighbours,
  type ChunkView,
  type MeshConfig,
  type MeshLayers,
  type MeshRegion,
  meshChunkRegion,
} from '@nerima-games/mc-meshing'
import { Result } from 'effect'

type MeshingFailure = ReturnType<typeof meshChunkRegion> extends Result.Result<unknown, infer Failure> ? Failure : never

export type RemeshInput = Readonly<{
  readonly chunk: ChunkView
  readonly neighbours: ChunkNeighbours
}>

type Cell = readonly [number, number, number]
type CubeQuad = MeshLayers['opaque'][number]
type NeighbourSide = keyof ChunkNeighbours

/** The neighbour column each side shares with this chunk. */
const BORDER: Readonly<Record<NeighbourSide, Readonly<{ axis: 'x' | 'z'; own: number; theirs: number }>>> = {
  xNeg: { axis: 'x', own: -1, theirs: CHUNK_SIZE - 1 },
  xPos: { axis: 'x', own: CHUNK_SIZE, theirs: 0 },
  zNeg: { axis: 'z', own: -1, theirs: CHUNK_SIZE - 1 },
  zPos: { axis: 'z', own: CHUNK_SIZE, theirs: 0 },
}

const SIDES: ReadonlyArray<NeighbourSide> = ['xNeg', 'xPos', 'zNeg', 'zPos']
/** How far a change can affect geometry: diagonal AO and fluid corners reach one cell. */
const INFLUENCE_RADIUS = 1
const ONE = 1
const NONE = 0

const cellIndex = (height: number, lx: number, y: number, lz: number): number =>
  y + height * (lz + CHUNK_SIZE * lx)

/** A copy of one neighbour that keeps the shared column and drops the rest. */
const borderOnly = (view: ChunkView, side: NeighbourSide): ChunkView => {
  const { axis, theirs } = BORDER[side]
  const blocks = new Uint16Array(view.blocks.length)
  const states = view.blockStates && new Uint32Array(view.blockStates.length)
  for (let along = NONE; along < CHUNK_SIZE; along += ONE) {
    let lx = along
    let lz = theirs
    if (axis === 'x') {
      lx = theirs
      lz = along
    }
    const start = cellIndex(view.height, lx, NONE, lz)
    blocks.set(view.blocks.subarray(start, start + view.height), start)
    states?.set(view.blockStates!.subarray(start, start + view.height), start)
  }
  const copy: ChunkView = { blocks, coord: view.coord, height: view.height }
  if (states) {
    return { ...copy, blockStates: states }
  }
  return copy
}

const retain = ({ chunk, neighbours }: RemeshInput): RemeshInput => {
  const borders: { -readonly [Side in NeighbourSide]?: ChunkView } = {}
  for (const side of SIDES) {
    const view = neighbours[side]
    if (view) {
      borders[side] = borderOnly(view, side)
    }
  }
  return { chunk, neighbours: borders }
}

type Bounds = { readonly min: [number, number, number]; readonly max: [number, number, number] }

const include = (bounds: Bounds, cell: Cell): void => {
  for (const axis of [0, 1, 2] as const) {
    bounds.min[axis] = Math.min(bounds.min[axis], cell[axis])
    bounds.max[axis] = Math.max(bounds.max[axis], cell[axis])
  }
}

const differs = (before: ChunkView, after: ChunkView, index: number): boolean =>
  before.blocks[index] !== after.blocks[index] || before.blockStates?.[index] !== after.blockStates?.[index]

const scanColumn = (
  before: ChunkView,
  after: ChunkView,
  { bounds, source, target }: {
    readonly bounds: Bounds
    readonly source: readonly [number, number]
    readonly target: readonly [number, number]
  },
): void => {
  const start = cellIndex(after.height, source[0], NONE, source[1])
  for (let y = NONE; y < after.height; y += ONE) {
    if (differs(before, after, start + y)) {
      include(bounds, [target[0], y, target[1]])
    }
  }
}

const scanOwn = (before: ChunkView, after: ChunkView, bounds: Bounds): void => {
  for (let lx = NONE; lx < CHUNK_SIZE; lx += ONE) {
    for (let lz = NONE; lz < CHUNK_SIZE; lz += ONE) {
      scanColumn(before, after, { bounds, source: [lx, lz], target: [lx, lz] })
    }
  }
}

const scanSide = (before: ChunkView, after: ChunkView, side: NeighbourSide, bounds: Bounds): void => {
  const { axis, own, theirs } = BORDER[side]
  for (let along = NONE; along < CHUNK_SIZE; along += ONE) {
    if (axis === 'x') {
      scanColumn(before, after, { bounds, source: [theirs, along], target: [own, along] })
    } else {
      scanColumn(before, after, { bounds, source: [along, theirs], target: [along, own] })
    }
  }
}

const sameShape = (before: RemeshInput, after: RemeshInput): boolean =>
  before.chunk.height === after.chunk.height &&
  SIDES.every((side) => (before.neighbours[side] === undefined) === (after.neighbours[side] === undefined))

const EMPTY_REGION: MeshRegion = { max: [0, 0, 0], min: [0, 0, 0] }

/** The box of cells whose geometry may differ, clipped to this chunk. */
const dirtyRegionBetween = (before: RemeshInput, after: RemeshInput): MeshRegion => {
  const bounds: Bounds = {
    max: [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY],
    min: [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
  }
  scanOwn(before.chunk, after.chunk, bounds)
  for (const side of SIDES) {
    const previous = before.neighbours[side]
    const next = after.neighbours[side]
    if (previous && next) {
      scanSide(previous, next, side, bounds)
    }
  }
  if (bounds.min[0] > bounds.max[0]) {
    return EMPTY_REGION
  }
  const limit: Cell = [CHUNK_SIZE, after.chunk.height, CHUNK_SIZE]
  const clip = (value: number, axis: 0 | 1 | 2): number => Math.min(limit[axis], Math.max(NONE, value))
  const low = (axis: 0 | 1 | 2): number => clip(bounds.min[axis] - INFLUENCE_RADIUS, axis)
  const high = (axis: 0 | 1 | 2): number => clip(bounds.max[axis] + INFLUENCE_RADIUS + ONE, axis)
  return { max: [high(0), high(1), high(2)], min: [low(0), low(1), low(2)] }
}

type Span = readonly [number, number]
type QuadSpans = readonly [Span, Span, Span]

/** Cells a cube quad covers. `width` runs along y on x faces; `height` runs along z there. */
const quadSpans = ({ direction, height, lx, lz, width, y }: CubeQuad): QuadSpans => {
  switch (direction) {
    case 'xPos':
    case 'xNeg':
      return [[lx, lx + ONE], [y, y + width], [lz, lz + height]]
    case 'yPos':
    case 'yNeg':
      return [[lx, lx + width], [y, y + ONE], [lz, lz + height]]
    default:
      return [[lx, lx + width], [y, y + height], [lz, lz + ONE]]
  }
}

const quadFromSpans = (quad: CubeQuad, [[x0, x1], [y0, y1], [z0, z1]]: QuadSpans): CubeQuad => {
  const origin = { lx: x0, lz: z0, y: y0 }
  switch (quad.direction) {
    case 'xPos':
    case 'xNeg':
      return { ...quad, ...origin, height: z1 - z0, width: y1 - y0 }
    case 'yPos':
    case 'yNeg':
      return { ...quad, ...origin, height: z1 - z0, width: x1 - x0 }
    default:
      return { ...quad, ...origin, height: y1 - y0, width: x1 - x0 }
  }
}

const withSpan = (spans: QuadSpans, axis: 0 | 1 | 2, span: Span): QuadSpans => {
  const next: [Span, Span, Span] = [spans[0], spans[1], spans[2]]
  next[axis] = span
  return next
}

/** The parts of `quad` outside `region`, as at most one slab below and above it per axis. */
const clipOutside = (quad: CubeQuad, region: MeshRegion): ReadonlyArray<CubeQuad> => {
  const spans = quadSpans(quad)
  const overlaps = ([start, end]: Span, axis: 0 | 1 | 2): boolean => start < region.max[axis] && end > region.min[axis]
  if (!(overlaps(spans[0], 0) && overlaps(spans[1], 1) && overlaps(spans[2], 2))) {
    return [quad]
  }
  const pieces: Array<CubeQuad> = []
  let remaining = spans
  for (const axis of [0, 1, 2] as const) {
    const [start, end] = remaining[axis]
    const low = Math.max(start, region.min[axis])
    const high = Math.min(end, region.max[axis])
    if (start < low) {
      pieces.push(quadFromSpans(quad, withSpan(remaining, axis, [start, low])))
    }
    if (high < end) {
      pieces.push(quadFromSpans(quad, withSpan(remaining, axis, [high, end])))
    }
    remaining = withSpan(remaining, axis, [low, high])
  }
  return pieces
}

const subtract = <Item>(items: ReadonlyArray<Item>, removed: ReadonlyArray<Item>): Array<Item> => {
  const pending = new Map<string, number>()
  for (const item of removed) {
    const key = JSON.stringify(item)
    pending.set(key, (pending.get(key) ?? NONE) + ONE)
  }
  return items.filter((item) => {
    const key = JSON.stringify(item)
    const count = pending.get(key) ?? NONE
    if (count === NONE) {
      return true
    }
    pending.set(key, count - ONE)
    return false
  })
}

const splice = (
  cached: MeshLayers,
  { fresh, region, stale }: { readonly fresh: MeshLayers; readonly region: MeshRegion; readonly stale: MeshLayers },
): MeshLayers => {
  const cube = (layer: 'opaque' | 'water' | 'transparentSolid'): Array<CubeQuad> => [
    ...cached[layer].flatMap((quad) => clipOutside(quad, region)),
    ...fresh[layer],
  ]
  return {
    crossPlants: [...subtract(cached.crossPlants, stale.crossPlants), ...fresh.crossPlants],
    fluids: [...subtract(cached.fluids, stale.fluids), ...fresh.fluids],
    opaque: cube('opaque'),
    specialBlocks: [...subtract(cached.specialBlocks, stale.specialBlocks), ...fresh.specialBlocks],
    transparentSolid: cube('transparentSolid'),
    water: cube('water'),
  }
}

export type PartialRemesh = Readonly<{ layers: MeshLayers; region: MeshRegion }>

export type PartialRemeshCache = Readonly<{
  /** `undefined` when there is nothing to splice into and the chunk needs a full mesh. */
  remesh: (key: string, input: RemeshInput, config: MeshConfig) => Result.Result<PartialRemesh | undefined, MeshingFailure>
  remember: (key: string, input: RemeshInput, layers: MeshLayers) => void
  forget: (key: string) => void
}>

export const makePartialRemeshCache = (): PartialRemeshCache => {
  const entries = new Map<string, Readonly<{ input: RemeshInput; layers: MeshLayers }>>()
  return {
    forget: (key) => {
      entries.delete(key)
    },
    remember: (key, input, layers) => {
      entries.set(key, { input: retain(input), layers })
    },
    remesh: (key, input, config) => {
      const entry = entries.get(key)
      if (!entry || !sameShape(entry.input, input)) {
        return Result.succeed(undefined)
      }
      const region = dirtyRegionBetween(entry.input, input)
      return Result.map(
        Result.all({
          fresh: meshChunkRegion(input.chunk, input.neighbours, config, region),
          stale: meshChunkRegion(entry.input.chunk, entry.input.neighbours, config, region),
        }),
        ({ fresh, stale }) => ({
          layers: splice(entry.layers, { fresh: fresh.layers, region, stale: stale.layers }),
          region,
        }),
      )
    },
  }
}
