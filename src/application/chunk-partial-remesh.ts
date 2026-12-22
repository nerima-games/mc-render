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
  type ChunkView,
  type MeshConfig,
  type MeshLayers,
  type MeshRegion,
  meshChunkRegion,
} from '@nerima-games/mc-meshing'
import type { ChunkCoord } from '@nerima-games/mc-kernel'
import { Result } from 'effect'

type MeshingFailure = ReturnType<typeof meshChunkRegion> extends Result.Result<unknown, infer Failure> ? Failure : never

/** The four side neighbours the chunk store supplies. Diagonal neighbours are not tracked. */
type NeighbourSide = 'xNeg' | 'xPos' | 'zNeg' | 'zPos'

export type RemeshInput = Readonly<{
  readonly chunk: ChunkView
  readonly neighbours: Readonly<Partial<Record<NeighbourSide, ChunkView>>>
}>

type Cell = readonly [number, number, number]
type CubeQuad = MeshLayers['opaque'][number]

const NONE = 0
const ONE = 1
const X_AXIS = 0
const Y_AXIS = 1
const Z_AXIS = 2
type Axis = typeof X_AXIS | typeof Y_AXIS | typeof Z_AXIS
const AXES: ReadonlyArray<Axis> = [X_AXIS, Y_AXIS, Z_AXIS]
/** The column of a negative-side neighbour, in this chunk's coordinates. */
const BEFORE_FIRST_COLUMN = -1
const LAST_COLUMN = CHUNK_SIZE - ONE

/** The neighbour column each side shares with this chunk. */
const BORDER: Readonly<Record<NeighbourSide, Readonly<{ axis: 'x' | 'z'; own: number; theirs: number }>>> = {
  xNeg: { axis: 'x', own: BEFORE_FIRST_COLUMN, theirs: LAST_COLUMN },
  xPos: { axis: 'x', own: CHUNK_SIZE, theirs: NONE },
  zNeg: { axis: 'z', own: BEFORE_FIRST_COLUMN, theirs: LAST_COLUMN },
  zPos: { axis: 'z', own: CHUNK_SIZE, theirs: NONE },
}

const SIDES: ReadonlyArray<NeighbourSide> = ['xNeg', 'xPos', 'zNeg', 'zPos']
/** How far a change can affect geometry: diagonal AO and fluid corners reach one cell. */
const INFLUENCE_RADIUS = 1

const cellIndex = (height: number, [lx, y, lz]: Cell): number => y + height * (lz + CHUNK_SIZE * lx)

/** The one column of a neighbour that this chunk's geometry reads, `CHUNK_SIZE * height` cells. */
type Border = Readonly<{
  coord: ChunkView['coord']
  height: number
  blocks: Uint16Array
  states: Uint32Array | undefined
}>

type Retained = Readonly<{
  chunk: ChunkView
  borders: Readonly<Partial<Record<NeighbourSide, Border>>>
}>

/** Where each border column starts in the neighbour's full storage. */
const columnStarts = (height: number, side: NeighbourSide): ReadonlyArray<number> => {
  const { axis, theirs } = BORDER[side]
  return Array.from(Array.from({ length: CHUNK_SIZE }).keys(), (along) => {
    if (axis === 'x') {
      return cellIndex(height, [theirs, NONE, along])
    }
    return cellIndex(height, [along, NONE, theirs])
  })
}

const compact = (view: ChunkView, side: NeighbourSide): Border => {
  const { blockStates, height } = view
  const blocks = new Uint16Array(CHUNK_SIZE * height)
  const states = blockStates && new Uint32Array(CHUNK_SIZE * height)
  columnStarts(height, side).forEach((start, along) => {
    blocks.set(view.blocks.subarray(start, start + height), along * height)
    if (blockStates) {
      states?.set(blockStates.subarray(start, start + height), along * height)
    }
  })
  return { blocks, coord: view.coord, height, states }
}

/** A full-size view holding only the border column, for meshing the previous geometry. */
const expand = ({ blocks, coord, height, states }: Border, side: NeighbourSide): ChunkView => {
  const cells = CHUNK_SIZE * CHUNK_SIZE * height
  const full = new Uint16Array(cells)
  const fullStates = states && new Uint32Array(cells)
  columnStarts(height, side).forEach((start, along) => {
    full.set(blocks.subarray(along * height, (along + ONE) * height), start)
    if (states) {
      fullStates?.set(states.subarray(along * height, (along + ONE) * height), start)
    }
  })
  const view: ChunkView = { blocks: full, coord, height }
  if (fullStates) {
    return { ...view, blockStates: fullStates }
  }
  return view
}

const retain = ({ chunk, neighbours }: RemeshInput): Retained => {
  const borders: Partial<Record<NeighbourSide, Border>> = {}
  for (const side of SIDES) {
    const view = neighbours[side]
    if (view) {
      borders[side] = compact(view, side)
    }
  }
  return { borders, chunk }
}

const expandRetained = ({ borders, chunk }: Retained): RemeshInput => {
  const neighbours: { -readonly [Side in NeighbourSide]?: ChunkView } = {}
  for (const side of SIDES) {
    const border = borders[side]
    if (border) {
      neighbours[side] = expand(border, side)
    }
  }
  return { chunk, neighbours }
}

type Bounds = { readonly min: [number, number, number]; readonly max: [number, number, number] }

const include = (bounds: Bounds, cell: Cell): void => {
  for (const axis of AXES) {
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
  const [lx, lz] = source
  const start = cellIndex(after.height, [lx, NONE, lz])
  const [targetX, targetZ] = target
  for (let y = NONE; y < after.height; y += ONE) {
    if (differs(before, after, start + y)) {
      include(bounds, [targetX, y, targetZ])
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

const borderDiffers = (
  before: Border,
  after: ChunkView,
  { kept, next }: { readonly kept: number; readonly next: number },
): boolean => before.blocks[kept] !== after.blocks[next] || before.states?.[kept] !== after.blockStates?.[next]

const scanSide = (
  before: Border,
  after: ChunkView,
  { bounds, side }: { readonly bounds: Bounds; readonly side: NeighbourSide },
): void => {
  const { axis, own } = BORDER[side]
  columnStarts(after.height, side).forEach((start, along) => {
    let column: readonly [number, number] = [along, own]
    if (axis === 'x') {
      column = [own, along]
    }
    const [lx, lz] = column
    for (let y = NONE; y < after.height; y += ONE) {
      if (borderDiffers(before, after, { kept: along * after.height + y, next: start + y })) {
        include(bounds, [lx, y, lz])
      }
    }
  })
}

const sameShape = (before: Retained, after: RemeshInput): boolean =>
  before.chunk.height === after.chunk.height &&
  SIDES.every((side) => (before.borders[side] === undefined) === (after.neighbours[side] === undefined))

const EMPTY_REGION: MeshRegion = { max: [NONE, NONE, NONE], min: [NONE, NONE, NONE] }

const changedBounds = (before: Retained, after: RemeshInput): Bounds => {
  const bounds: Bounds = {
    max: [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY],
    min: [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
  }
  scanOwn(before.chunk, after.chunk, bounds)
  for (const side of SIDES) {
    const previous = before.borders[side]
    const next = after.neighbours[side]
    if (previous && next) {
      scanSide(previous, next, { bounds, side })
    }
  }
  return bounds
}

/** The box of cells whose geometry may differ, clipped to this chunk. */
const dirtyRegionBetween = (before: Retained, after: RemeshInput): MeshRegion => {
  const { max, min } = changedBounds(before, after)
  if (min[X_AXIS] > max[X_AXIS]) {
    return EMPTY_REGION
  }
  const limit: Cell = [CHUNK_SIZE, after.chunk.height, CHUNK_SIZE]
  const clip = (value: number, axis: Axis): number => Math.min(limit[axis], Math.max(NONE, value))
  const low = (axis: Axis): number => clip(min[axis] - INFLUENCE_RADIUS, axis)
  const high = (axis: Axis): number => clip(max[axis] + INFLUENCE_RADIUS + ONE, axis)
  return { max: [high(X_AXIS), high(Y_AXIS), high(Z_AXIS)], min: [low(X_AXIS), low(Y_AXIS), low(Z_AXIS)] }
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

const withSpan = (spans: QuadSpans, axis: Axis, span: Span): QuadSpans => {
  const next: [Span, Span, Span] = [...spans]
  next[axis] = span
  return next
}

const overlaps = (spans: QuadSpans, region: MeshRegion): boolean =>
  AXES.every((axis) => {
    const [start, end] = spans[axis]
    return start < region.max[axis] && end > region.min[axis]
  })

/** Cut `spans` along one axis into the slabs outside `region` and the part still inside it. */
const cutAxis = (
  spans: QuadSpans,
  axis: Axis,
  region: MeshRegion,
): Readonly<{ outside: ReadonlyArray<QuadSpans>; inside: QuadSpans }> => {
  const [start, end] = spans[axis]
  const low = Math.max(start, region.min[axis])
  const high = Math.min(end, region.max[axis])
  const outside: Array<QuadSpans> = []
  if (start < low) {
    outside.push(withSpan(spans, axis, [start, low]))
  }
  if (high < end) {
    outside.push(withSpan(spans, axis, [high, end]))
  }
  return { inside: withSpan(spans, axis, [low, high]), outside }
}

/** The parts of `quad` outside `region`, as at most one slab below and above it per axis. */
const clipOutside = (quad: CubeQuad, region: MeshRegion): ReadonlyArray<CubeQuad> => {
  let remaining = quadSpans(quad)
  if (!overlaps(remaining, region)) {
    return [quad]
  }
  const pieces: Array<CubeQuad> = []
  for (const axis of AXES) {
    const { inside, outside } = cutAxis(remaining, axis, region)
    pieces.push(...outside.map((spans) => quadFromSpans(quad, spans)))
    remaining = inside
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
  remesh: (
    coord: ChunkCoord,
    input: RemeshInput,
    config: MeshConfig,
  ) => Result.Result<PartialRemesh | undefined, MeshingFailure>
  remember: (coord: ChunkCoord, input: RemeshInput, layers: MeshLayers) => void
  forget: (coord: ChunkCoord) => void
}>

const keyOf = ({ cx, cz }: ChunkCoord): string => `${cx},${cz}`

export const makePartialRemeshCache = (): PartialRemeshCache => {
  const entries = new Map<string, Readonly<{ input: Retained; layers: MeshLayers }>>()
  return {
    forget: (coord) => {
      entries.delete(keyOf(coord))
    },
    remember: (coord, input, layers) => {
      entries.set(keyOf(coord), { input: retain(input), layers })
    },
    remesh: (coord, input, config) => {
      const entry = entries.get(keyOf(coord))
      if (!entry || !sameShape(entry.input, input)) {
        return Result.succeed(undefined)
      }
      const region = dirtyRegionBetween(entry.input, input)
      const previous = expandRetained(entry.input)
      return Result.map(
        Result.all({
          fresh: meshChunkRegion(input.chunk, input.neighbours, config, region),
          stale: meshChunkRegion(previous.chunk, previous.neighbours, config, region),
        }),
        ({ fresh, stale }) => ({
          layers: splice(entry.layers, { fresh: fresh.layers, region, stale: stale.layers }),
          region,
        }),
      )
    },
  }
}
