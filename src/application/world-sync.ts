/**
 * The chunk-to-screen path: drain what changed, mesh it, put it in the scene.
 *
 * docs/responsibility.md gives this repository 「`ChunkStore.subscribeDirty` を
 * 購読 → メッシュ更新」, and this is that line. It is the last seam between a
 * world that exists in memory and a world that is drawn — before it,
 * `makeWorldRenderer` had `setChunk` and nothing in the organisation called it,
 * so a composed game acquired a WebGL2 context, ran its frame loop, and cleared
 * to sky blue over an empty scene.
 *
 * `syncWorld` takes ports so its state transition remains testable without a
 * generator, mesher or GPU. `application/chunk-store-mesher.ts` is the concrete
 * adapter from the published worldgen and meshing packages to those ports.
 *
 * The consequence worth stating: `syncWorld` is fully testable in Node against
 * a fake that returns three coordinates, with no world generator, no mesher and
 * no GPU. What it CANNOT tell you is whether the resulting pixels are right —
 * `test/support/fake-three.ts`'s header lists that, and mc-compose's Playwright
 * run is the only thing in the organisation that can answer it.
 *
 * ---------------------------------------------------------------------------
 * WHY DRAINING IS PULL AND NOT A CALLBACK
 * ---------------------------------------------------------------------------
 *
 * mc-worldgen's `ChunkDirtySubscription` exposes `drain` — "everything that
 * changed since the previous drain, clears the pending set" — rather than
 * firing per edit, and this file is shaped to that rather than adapting it.
 *
 * The reason is coalescing, and it is the same reason `setChunk` REPLACES
 * rather than adds: a falling column of sand dirties one chunk on every tick of
 * its fall. A callback per edit would re-mesh that chunk once per tick; one
 * drain per frame re-meshes it once per frame, which is the most often anything
 * can be seen. The batch is the unit of work because the frame is.
 */
import { BLOCK_IDS, type BlockId, type ChunkCoord, blockTypeOfId, chunkCoord, propertyOfBlockId } from '@nerima-games/mc-kernel'
import { BLOCK_TEXTURE_ALPHA_MODES, type BlockTextureLookupError, type QuadTileLookup } from '../domain/block-texture-map.js'
import {
  type BlockShapeQuad,
  type CrossPlantQuad,
  type FluidQuad,
  type GeometryQuad,
  type MeshQuad,
  type QuadColor,
  type QuadTile,
  type SpecialBlockQuad,
  buildBlockShapeGeometry,
  buildChunkGeometry,
  buildCrossPlantGeometry,
  buildFluidGeometry,
  combineChunkGeometry,
} from '../domain/chunk-geometry.js'
import { CHUNK_SIZE, meshChunk } from '@nerima-games/mc-meshing'
import { type ChunkGeometryUpdate, type ChunkKey, type WorldRenderer } from './world-renderer.js'
import { type ChunkMeshInfo, type ChunkMeshStatistics, chunkMeshStatistics } from '../domain/chunk-mesh-statistics.js'
import { Effect, Fiber, Ref, Result, Schema, Semaphore } from 'effect'
import { KEEP_SEAMS, type SeamCloser, seamCloserFor } from '../domain/chunk-seams.js'
import { type LightQueueUnderflowError, chunkKeyOf as worldgenChunkKeyOf } from '@nerima-games/mc-worldgen'
import type { ChunkMeshingWorkerFailure } from './chunk-meshing-worker.js'
import type { ChunkUploadSnapshot } from './chunk-upload-observation.js'
import type { LodInputError } from '../domain/level-of-detail.js'
import type { WorkerCount } from '../domain/worker-parallelism.js'
import type { WorkerPoolFailure } from './worker-pool.js'

/**
 * Which chunk, in chunk coordinates.
 *
 * Structurally mc-worldgen's `ChunkCoord`, so a host passes its own through
 * with no adaptation — but NOT a mirror of it: `ChunkCoord` is branded there
 * and this is not, because nothing here validates a coordinate and a brand this
 * file could mint would be a brand that means nothing.
 */
export type ChunkRef = ChunkCoord

/** What changed since the last drain. Structurally mc-worldgen's `ChunkDirtyBatch`. */
export type DirtyBatch = {
  readonly changed: ReadonlyArray<ChunkRef>
  readonly removed: ReadonlyArray<ChunkRef>
}

/**
 * The one question this file asks the world: what changed?
 *
 * Structurally the `drain` member of mc-worldgen's `ChunkDirtySubscription`, so
 * a host writes `{ drain: subscription.drain }` and is done.
 */
export type DirtySource = {
  readonly drain: Effect.Effect<DirtyBatch>
}

/** The part of mc-worldgen's dirty subscription used by the renderer. */
export type DirtySubscription = DirtySource & {
  readonly unsubscribe: Effect.Effect<void>
}

/** The narrow ChunkStore surface required to attach a renderer. */
export type DirtySubscriptionStore = {
  readonly subscribeDirty: Effect.Effect<DirtySubscription>
}

/**
 * The other question: what are this chunk's visible faces?
 *
 * Returns `undefined` for a chunk that cannot be meshed right now — not an
 * empty array, and the distinction is load-bearing. An EMPTY ARRAY means "this
 * chunk has no visible faces", which is a real and common answer at the edge of
 * the world, and the honest response is to put an empty geometry in the scene.
 * `undefined` means "ask again later" because the chunk itself is not loaded.
 * Missing neighbours do not defer meshing: their boundary faces are drawn, and
 * mc-worldgen dirties the resident neighbour when a chunk arrives or leaves so
 * the seam is meshed again.
 *
 * Collapsing the two would remove a previously visible chunk when a transient
 * lookup cannot supply its contents.
 */
export type ChunkMesh = ReadonlyArray<MeshQuad> & {
  readonly renderLayers?: {
    readonly opaque: ReadonlyArray<MeshQuad>
    readonly cutout: ReadonlyArray<MeshQuad>
    readonly transparentSolid: ReadonlyArray<MeshQuad>
    readonly water: ReadonlyArray<MeshQuad>
  }
  readonly blockShapes?: ReadonlyArray<BlockShapeQuad>
  readonly crossPlants?: ReadonlyArray<CrossPlantQuad>
  readonly specialBlocks?: ReadonlyArray<SpecialBlockQuad>
  readonly fluids?: ReadonlyArray<FluidQuad>
  /** Absent from custom meshers, which count as a full LOD 0 mesh. */
  readonly info?: ChunkMeshInfo
}
type ChunkMeshCollectionField = 'blockShapes' | 'crossPlants' | 'fluids' | 'specialBlocks'
type ChunkMeshGeometryInputField = ChunkMeshCollectionField | 'renderLayers'
type ChunkMeshGeometryInputFailure = Readonly<{
  readonly _tag: 'ChunkMeshGeometryInputFailure'
  readonly field: ChunkMeshGeometryInputField
}>
type ChunkMeshGeometryInput = Readonly<{
  readonly blockShapes: NonNullable<ChunkMesh['blockShapes']>
  readonly crossPlants: NonNullable<ChunkMesh['crossPlants']>
  readonly fluids: NonNullable<ChunkMesh['fluids']>
  readonly renderLayers: NonNullable<ChunkMesh['renderLayers']>
  readonly specialBlocks: NonNullable<ChunkMesh['specialBlocks']>
}>
export type ChunkMesherError = ReturnType<typeof meshChunk> extends Result.Result<unknown, infer Failure>
  ? | Failure
    | BlockTextureLookupError
    | ChunkMeshGeometryInputFailure
    | LightQueueUnderflowError
    | ChunkMeshingWorkerFailure
    | WorkerPoolFailure
    | LodInputError
  : never
export type StagedChunkMesh = Readonly<{ mesh: ChunkMesh; commit: () => void }>
export type WorkerPreparation =
  | Readonly<{ _tag: 'absent' | 'cancelled' | 'full' }>
  | Readonly<{ _tag: 'prepared'; value: StagedChunkMesh }>
export type ChunkMesher = ((chunk: ChunkRef) => Effect.Effect<ChunkMesh | undefined, ChunkMesherError>) & {
  /** Worker-backed meshers expose their fixed pool width to the frame batcher. */
  readonly concurrency?: WorkerCount
  readonly workerPipeline?: Readonly<{
    partial: (chunk: ChunkRef) => Effect.Effect<WorkerPreparation, ChunkMesherError>
    full: (chunk: ChunkRef) => Effect.Effect<WorkerPreparation, ChunkMesherError>
  }>
  /** Cancel queued/in-flight work when the corresponding chunk unloads. */
  readonly cancel?: (chunk: ChunkRef) => Effect.Effect<void>
  /** Resident chunks whose cached LOD no longer matches the current camera chunk. */
  readonly refreshLod?: () => Result.Result<ReadonlyArray<ChunkRef>, ChunkMesherError>
}

const FLUID_KIND_BY_BLOCK_ID = new Map<BlockId, 'lava' | 'water'>(
  BLOCK_IDS.flatMap((blockId) => {
    const fluid = Result.getOrThrow(propertyOfBlockId(blockId, 'fluid'))
    if (fluid === 'lava' || fluid === 'water') {
      return [[blockId, fluid] as const]
    }
    return []
  }),
)

const splitFluidsByKind = (fluids: ReadonlyArray<FluidQuad>) => {
  const water: Array<FluidQuad> = []
  const transparent: Array<FluidQuad> = []
  for (const fluid of fluids) {
    if (FLUID_KIND_BY_BLOCK_ID.get(fluid.blockId) === 'water') {
      water.push(fluid)
    } else {
      transparent.push(fluid)
    }
  }
  return { transparent, water }
}

type ChunkLayerGeometryBuffers = Pick<
  ChunkGeometryUpdate,
  'buffers' | 'cutoutBuffers' | 'transparentSolidBuffers' | 'waterBuffers'
>

/** How a chunk coordinate becomes the renderer's key. */
export const chunkKeyOf = (chunk: ChunkRef): ChunkKey =>
  worldgenChunkKeyOf(chunkCoord(chunk.cx, chunk.cz))

/**
 * The world-space corner of a chunk.
 *
 * mc-meshing emits chunk-LOCAL positions and says "mc-render applies the
 * offset" (`mc-meshing/domain/mesh.ts:143`), and this is where it is applied.
 * `CHUNK_SIZE` comes from this repository's local LOD vocabulary, backed by the
 * shared kernel constant, rather than a duplicated literal.
 *
 * There is no Y term because there is no vertical chunking: `CHUNK_HEIGHT` is
 * the whole column.
 */
export const chunkOrigin = (chunk: ChunkRef): readonly [number, number] => [
  chunk.cx * CHUNK_SIZE,
  chunk.cz * CHUNK_SIZE,
]

const CUTOUT_SPECIAL_IDS: ReadonlySet<BlockId> = new Set(BLOCK_IDS.filter((blockId) => {
  const blockType = blockTypeOfId(blockId)
  return Result.isSuccess(blockType) && blockType.success !== undefined && BLOCK_TEXTURE_ALPHA_MODES[blockType.success] === 'cutout'
}))

const splitSpecialBlocks = (quads: ReadonlyArray<SpecialBlockQuad>) => {
  const opaque: Array<SpecialBlockQuad> = []
  const cutout: Array<SpecialBlockQuad> = []
  for (const quad of quads) {
    if (CUTOUT_SPECIAL_IDS.has(quad.blockId)) {
      cutout.push(quad)
    } else {
      opaque.push(quad)
    }
  }
  return { cutout, opaque }
}

const buildChunkLayerGeometryBuffers = ({
  blockShapes,
  chunk,
  color,
  crossPlants,
  specialBlocks,
  renderLayers,
  sealed,
  tile,
  transparentFluids,
  waterFluids,
}: {
  readonly blockShapes: ReadonlyArray<BlockShapeQuad>
  readonly chunk: ChunkRef
  readonly color: QuadColor | undefined
  readonly crossPlants: ReadonlyArray<CrossPlantQuad>
  readonly specialBlocks: ReadonlyArray<SpecialBlockQuad>
  readonly renderLayers: NonNullable<ChunkMesh['renderLayers']>
  readonly sealed: SeamCloser
  readonly tile: QuadTile | undefined
  readonly transparentFluids: ReadonlyArray<FluidQuad>
  readonly waterFluids: ReadonlyArray<FluidQuad>
}): ChunkLayerGeometryBuffers => {
  const [originX, originZ] = chunkOrigin(chunk)
  const special = splitSpecialBlocks(specialBlocks)
  return {
    buffers: combineChunkGeometry(
      sealed(renderLayers.opaque, buildChunkGeometry(renderLayers.opaque, originX, originZ, color, tile)),
      buildBlockShapeGeometry([...blockShapes, ...special.opaque], originX, originZ, color, tile),
    ),
    cutoutBuffers: combineChunkGeometry(
      sealed(renderLayers.cutout, buildChunkGeometry(renderLayers.cutout, originX, originZ, color, tile)),
      buildCrossPlantGeometry(crossPlants, originX, originZ, color, tile),
      buildBlockShapeGeometry(special.cutout, originX, originZ, color, tile),
    ),
    transparentSolidBuffers: combineChunkGeometry(
      buildChunkGeometry(renderLayers.transparentSolid, originX, originZ, color, tile),
      buildFluidGeometry(transparentFluids, originX, originZ, color, tile),
    ),
    waterBuffers: combineChunkGeometry(
      buildChunkGeometry(renderLayers.water, originX, originZ, color, tile),
      buildFluidGeometry(waterFluids, originX, originZ, color, tile),
    ),
  }
}

const buildChunkLayerGeometryBuffersWithLookup = ({
  blockShapes,
  chunk,
  color,
  crossPlants,
  specialBlocks,
  renderLayers,
  sealed,
  tileLookup,
  transparentFluids,
  waterFluids,
}: {
  readonly blockShapes: ReadonlyArray<BlockShapeQuad>
  readonly chunk: ChunkRef
  readonly color: QuadColor | undefined
  readonly crossPlants: ReadonlyArray<CrossPlantQuad>
  readonly specialBlocks: ReadonlyArray<SpecialBlockQuad>
  readonly renderLayers: NonNullable<ChunkMesh['renderLayers']>
  readonly sealed: SeamCloser
  readonly tileLookup: QuadTileLookup
  readonly transparentFluids: ReadonlyArray<FluidQuad>
  readonly waterFluids: ReadonlyArray<FluidQuad>
}): Result.Result<ChunkLayerGeometryBuffers, BlockTextureLookupError> => {
  const [originX, originZ] = chunkOrigin(chunk)
  const special = splitSpecialBlocks(specialBlocks)
  return Result.map(
    Result.all({
      blockShapes: buildBlockShapeGeometry([...blockShapes, ...special.opaque], originX, originZ, color, {
        resolve: tileLookup,
      }),
      crossPlants: buildCrossPlantGeometry(crossPlants, originX, originZ, color, { resolve: tileLookup }),
      cutout: buildChunkGeometry(renderLayers.cutout, originX, originZ, color, { resolve: tileLookup }),
      cutoutSpecial: buildBlockShapeGeometry(special.cutout, originX, originZ, color, { resolve: tileLookup }),
      opaque: buildChunkGeometry(renderLayers.opaque, originX, originZ, color, { resolve: tileLookup }),
      transparent: buildChunkGeometry(renderLayers.transparentSolid, originX, originZ, color, {
        resolve: tileLookup,
      }),
      transparentFluids: buildFluidGeometry(transparentFluids, originX, originZ, color, { resolve: tileLookup }),
      water: buildChunkGeometry(renderLayers.water, originX, originZ, color, { resolve: tileLookup }),
      waterFluids: buildFluidGeometry(waterFluids, originX, originZ, color, { resolve: tileLookup }),
    }),
    ({ blockShapes: shapes, crossPlants: plants, cutout, cutoutSpecial, opaque, transparent, transparentFluids: transparentFluidGeometry, water, waterFluids: waterFluidGeometry }) => ({
      buffers: combineChunkGeometry(sealed(renderLayers.opaque, opaque), shapes),
      cutoutBuffers: combineChunkGeometry(sealed(renderLayers.cutout, cutout), plants, cutoutSpecial),
      transparentSolidBuffers: combineChunkGeometry(transparent, transparentFluidGeometry),
      waterBuffers: combineChunkGeometry(water, waterFluidGeometry),
    }),
  )
}

/** What one `syncWorld` pass did. Diagnostics, and what the tests assert on. */
export type SyncReport = {
  /** Chunks re-meshed and put in the scene. */
  readonly meshed: number
  /** Deferred chunks: queued or in-flight worker jobs, or synchronous mesher results of `undefined`. */
  readonly deferred: number
  /** Chunks taken out of the scene. */
  readonly removed: number
  /** Typed chunk failures and update-scoped LOD refresh failures, when any occurred. */
  readonly faults?: ReadonlyArray<SyncFault>
}

/** Nothing changed. Allocation-free, and the common case once a world settles. */
export const EMPTY_SYNC_REPORT: SyncReport = { deferred: 0, meshed: 0, removed: 0 }

/** Everything a caller may vary. */
export type SyncOptions = {
  /** Enable upload observations for subsequently created geometry. */
  readonly observeUploads?: boolean
  /** Vertex colouring. Defaults to `buildChunkGeometry`'s AO-only grey. */
  readonly color?: QuadColor
  /** Resolve vertex colouring after meshing, for chunk-scoped data such as light. */
  readonly colorForChunk?: (
    chunk: ChunkRef,
    quads: ReadonlyArray<GeometryQuad>,
  ) => Effect.Effect<QuadColor, ChunkMesherError>
  /** Atlas tile per quad. Direct `syncWorld` calls default to the untextured tile. */
  readonly tile?: QuadTile
  /** Typed atlas lookup used by the attached texture path. */
  readonly tileLookup?: QuadTileLookup
}

type ChunkMeshingFault = Readonly<{
  readonly chunk: ChunkRef
  readonly error: ChunkMesherError
}>

type SyncFault = Readonly<{
  readonly chunk: ChunkRef | undefined
  readonly error: ChunkMesherError
}>

type ChunkRenderFault = Readonly<{
  readonly _tag: 'ChunkRenderFault'
  readonly chunk: ChunkRef | undefined
  readonly error: ChunkMesherError
  readonly occurrences: number
}>

export type ChunkUploadState = 'absent' | 'empty' | 'failed' | 'pending' | 'meshed' | 'uploaded' | 'unobservable'

export type ChunkUploadObservation = Readonly<{ readonly state: ChunkUploadState; readonly visible: boolean }>

type ChunkRequestTracker = {
  readonly changed: (chunks: ReadonlyArray<ChunkRef>) => void
  readonly removed: (chunks: ReadonlyArray<ChunkRef>) => void
  readonly failed: (chunks: ReadonlyArray<ChunkMeshingFault>) => void
  readonly applied: (
    updates: ReadonlyArray<ChunkGeometryUpdate>,
    statistics: ReadonlyMap<ChunkKey, ChunkMeshStatistics>,
  ) => void
  readonly statistics: ReadonlyMap<ChunkKey, ChunkMeshStatistics>
  readonly requests: Map<ChunkKey, 'pending' | 'failed' | 'ready'>
}

const makeChunkRequestTracker = (renderer: WorldRenderer, options: SyncOptions): ChunkRequestTracker => {
  if (options.observeUploads === true) { renderer.enableUploadObservation?.() }
  const requests = new Map<ChunkKey, 'pending' | 'failed' | 'ready'>()
  const statistics = new Map<ChunkKey, ChunkMeshStatistics>()
  return {
    applied: (updates, meshed) => {
      for (const update of updates) { requests.set(update.key, 'ready') }
      for (const [key, value] of meshed) { statistics.set(key, value) }
    },
    changed: (chunks) => { for (const chunk of chunks) { requests.set(chunkKeyOf(chunk), 'pending') } },
    failed: (faults) => { for (const fault of faults) { requests.set(chunkKeyOf(fault.chunk), 'failed') } },
    removed: (chunks) => {
      for (const chunk of chunks) {
        requests.delete(chunkKeyOf(chunk))
        statistics.delete(chunkKeyOf(chunk))
      }
    },
    requests,
    statistics,
  }
}

const OBSERVATION_EMPTY_COUNT = 0

const readyChunkObservation = (
  snapshot: ChunkUploadSnapshot | undefined,
  visible: boolean,
): ChunkUploadObservation => {
  if (snapshot === undefined) { return { state: 'unobservable', visible: false } }
  const { parts } = snapshot
  if (parts.length === OBSERVATION_EMPTY_COUNT) { return { state: 'empty', visible: false } }
  if (parts.some((part) => part.state === 'meshed')) { return { state: 'meshed', visible } }
  if (parts.some((part) => part.state === 'unobservable')) { return { state: 'unobservable', visible } }
  return { state: 'uploaded', visible }
}

const chunkObservation = (
  request: 'pending' | 'failed' | 'ready' | undefined,
  snapshot: ChunkUploadSnapshot | undefined,
): ChunkUploadObservation => {
  const visible = snapshot?.parts.some((part) => part.visible) ?? false
  if (request === undefined) { return { state: 'absent', visible: false } }
  if (request === 'failed') { return { state: 'failed', visible } }
  if (request === 'pending' && snapshot !== undefined) { return readyChunkObservation(snapshot, visible) }
  if (request === 'pending') { return { state: 'pending', visible } }
  return readyChunkObservation(snapshot, visible)
}

const observeChunkUpload = (
  renderer: WorldRenderer,
  tracker: ChunkRequestTracker,
  chunk: ChunkRef,
): Effect.Effect<ChunkUploadObservation> =>
  Effect.map(renderer.readChunkUpload?.(chunkKeyOf(chunk)) ?? Effect.succeed(undefined), (snapshot) =>
    chunkObservation(tracker.requests.get(chunkKeyOf(chunk)), snapshot))

/** A renderer's exclusive connection to one ChunkStore dirty subscription. */
export type WorldRendererAttachment = {
  /** Drain and apply at most one coalesced dirty batch. */
  readonly update: Effect.Effect<SyncReport>
  /** Drain accumulated typed render faults without clearing renderer state. */
  readonly drainFaults: Effect.Effect<ReadonlyArray<ChunkRenderFault>>
  /** Unsubscribe once; queued and future updates become no-ops. */
  readonly detach: Effect.Effect<void>
  readonly attached: Effect.Effect<boolean>
  /** Uploaded means bufferData was issued, not that GPU execution completed; unobservable means the upload cannot be observed. */
  readonly observeChunk: (chunk: ChunkRef) => Effect.Effect<ChunkUploadObservation>
  /** Quad, occlusion, LOD and remesh counts of the geometry last applied for `chunk`. */
  readonly chunkStatistics: (chunk: ChunkRef) => Effect.Effect<ChunkMeshStatistics | undefined>
}

/** The one frame-driven operation `render:chunk-sync` needs. */
export type ChunkSyncPort = {
  readonly update: Effect.Effect<SyncReport>
}

/** Default for headless callers and previews without a world attachment. */
export const NO_CHUNK_SYNC: ChunkSyncPort = {
  update: Effect.succeed(EMPTY_SYNC_REPORT),
}

/**
 * `syncWorld`'s per-chunk helpers, extracted so the drain-and-apply pass
 * itself reads as three calls rather than one function over the
 * `max-statements` threshold. Ordering (removals before changes) and
 * behaviour are unchanged; see `syncWorld`'s own doc comment for why that
 * order matters.
 */
/** The amount every one-more-chunk counter in this file advances by. */
const COUNT_STEP = 1
const EMPTY_GEOMETRY_COUNT = 0
const DEFAULT_MESHER_CONCURRENCY = 1

/** `options.colorForChunk` wins when given; otherwise the flat `options.color`. */
const resolveChunkColor = (
  options: SyncOptions,
  chunk: ChunkRef,
  quads: ReadonlyArray<GeometryQuad>,
): Effect.Effect<QuadColor | undefined, ChunkMesherError> => {
  if (options.colorForChunk === undefined) {
    return Effect.succeed(options.color)
  }
  return options.colorForChunk(chunk, quads)
}

const colorQuadsForMesh = (
  quads: ReadonlyArray<MeshQuad>,
  blockShapes: ReadonlyArray<BlockShapeQuad>,
  crossPlants: ReadonlyArray<CrossPlantQuad>,
  specialBlocks: ReadonlyArray<SpecialBlockQuad>,
): ReadonlyArray<GeometryQuad> => {
  if (
    crossPlants.length === EMPTY_GEOMETRY_COUNT &&
    blockShapes.length === EMPTY_GEOMETRY_COUNT &&
    specialBlocks.length === EMPTY_GEOMETRY_COUNT
  ) {
    return quads
  }
  return [...quads, ...crossPlants, ...blockShapes, ...specialBlocks]
}

const EMPTY_CHUNK_MESH_COLLECTIONS: Readonly<{
  readonly [Field in ChunkMeshCollectionField]: NonNullable<ChunkMesh[Field]>
}> = {
  blockShapes: [],
  crossPlants: [],
  fluids: [],
  specialBlocks: [],
}

const chunkMeshGeometryInputFailure = (
  field: ChunkMeshGeometryInputField,
): Result.Result<never, ChunkMeshGeometryInputFailure> =>
  Result.fail({ _tag: 'ChunkMeshGeometryInputFailure', field })

const optionalChunkMeshCollection = <Field extends ChunkMeshCollectionField>(
  mesh: ChunkMesh,
  field: Field,
): Result.Result<NonNullable<ChunkMesh[Field]>, ChunkMeshGeometryInputFailure> => {
  if (!Object.hasOwn(mesh, field)) {
    return Result.succeed(EMPTY_CHUNK_MESH_COLLECTIONS[field])
  }
  const collection = mesh[field]
  if (collection === undefined || !Array.isArray(collection)) {
    return chunkMeshGeometryInputFailure(field)
  }
  return Result.succeed(collection)
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const isChunkMeshRenderLayers = (
  value: unknown,
): value is NonNullable<ChunkMesh['renderLayers']> =>
  isRecord(value) &&
  Object.hasOwn(value, 'cutout') &&
  'cutout' in value &&
  Array.isArray(value['cutout']) &&
  Object.hasOwn(value, 'opaque') &&
  'opaque' in value &&
  Array.isArray(value['opaque']) &&
  Object.hasOwn(value, 'transparentSolid') &&
  'transparentSolid' in value &&
  Array.isArray(value['transparentSolid']) &&
  Object.hasOwn(value, 'water') &&
  'water' in value &&
  Array.isArray(value['water'])

const chunkMeshRenderLayers = (
  mesh: ChunkMesh,
): Result.Result<NonNullable<ChunkMesh['renderLayers']>, ChunkMeshGeometryInputFailure> => {
  if (!Object.hasOwn(mesh, 'renderLayers')) {
    return Result.succeed({
      cutout: [],
      opaque: mesh,
      transparentSolid: [],
      water: [],
    })
  }
  if (!isChunkMeshRenderLayers(mesh.renderLayers)) {
    return chunkMeshGeometryInputFailure('renderLayers')
  }
  return Result.succeed(mesh.renderLayers)
}

const geometryInputForMesh = (
  mesh: ChunkMesh,
): Result.Result<ChunkMeshGeometryInput, ChunkMeshGeometryInputFailure> =>
  Result.all({
    blockShapes: optionalChunkMeshCollection(mesh, 'blockShapes'),
    crossPlants: optionalChunkMeshCollection(mesh, 'crossPlants'),
    fluids: optionalChunkMeshCollection(mesh, 'fluids'),
    renderLayers: chunkMeshRenderLayers(mesh),
    specialBlocks: optionalChunkMeshCollection(mesh, 'specialBlocks'),
  })

const FULL_DETAIL_LOD = 0

/**
 * Simplified chunks keep their seams: the added vertices would outweigh what
 * simplifying saved. Blended layers do too, because the renderer sorts them in
 * fixed runs of six indices per face.
 */
const seamCloserForMesh = (
  { cutout, opaque, transparentSolid }: ChunkMeshGeometryInput['renderLayers'],
  chunk: ChunkRef,
  { lod }: ChunkMeshInfo,
): SeamCloser => {
  if (lod !== FULL_DETAIL_LOD) {
    return KEEP_SEAMS
  }
  return seamCloserFor([opaque, cutout, transparentSolid], chunk)
}

const buildLayerGeometryForMesh = (
  geometryInput: ChunkMeshGeometryInput,
  { chunk, info }: { readonly chunk: ChunkRef; readonly info: ChunkMeshInfo },
  color: QuadColor | undefined,
  fluidLayers: ReturnType<typeof splitFluidsByKind>,
  options: SyncOptions,
): ReturnType<typeof buildChunkLayerGeometryBuffersWithLookup> => {
  const sealed = seamCloserForMesh(geometryInput.renderLayers, chunk, info)
  if (options.tileLookup === undefined) {
    return Result.succeed(buildChunkLayerGeometryBuffers({
      blockShapes: geometryInput.blockShapes,
      chunk,
      color,
      crossPlants: geometryInput.crossPlants,
      renderLayers: geometryInput.renderLayers,
      sealed,
      specialBlocks: geometryInput.specialBlocks,
      tile: options.tile,
      transparentFluids: fluidLayers.transparent,
      waterFluids: fluidLayers.water,
    }))
  }
  return buildChunkLayerGeometryBuffersWithLookup({
    blockShapes: geometryInput.blockShapes,
    chunk,
    color,
    crossPlants: geometryInput.crossPlants,
    renderLayers: geometryInput.renderLayers,
    sealed,
    specialBlocks: geometryInput.specialBlocks,
    tileLookup: options.tileLookup,
    transparentFluids: fluidLayers.transparent,
    waterFluids: fluidLayers.water,
  })
}

type MeshedChunk = Readonly<{
  readonly update: ChunkGeometryUpdate
  readonly statistics: ChunkMeshStatistics
}>

const UNDESCRIBED_MESH: ChunkMeshInfo = { lod: 0, remesh: { kind: 'full' } }

const geometryForChunk = (
  chunk: ChunkRef,
  mesh: ChunkMesh,
  options: SyncOptions,
): Effect.Effect<MeshedChunk, ChunkMesherError> =>
  Effect.gen(function* () {
    const geometryInput = yield* Effect.fromResult(geometryInputForMesh(mesh))
    const info = mesh.info ?? UNDESCRIBED_MESH
    const fluidLayers = splitFluidsByKind(geometryInput.fluids)
    const color = yield* resolveChunkColor(
      options,
      chunk,
      colorQuadsForMesh(mesh, geometryInput.blockShapes, geometryInput.crossPlants, geometryInput.specialBlocks),
    )
    return {
      statistics: chunkMeshStatistics({ ...geometryInput, fluids: fluidLayers, info }),
      update: {
        ...(yield* Effect.fromResult(buildLayerGeometryForMesh(geometryInput, { chunk, info }, color, fluidLayers, options))),
        key: chunkKeyOf(chunk),
      },
    }
  })

/** Resolve one changed chunk's mesh, if the mesher has it ready. */
const meshChangedChunk = (
  chunk: ChunkRef,
  mesher: ChunkMesher,
  options: SyncOptions,
): Effect.Effect<MeshedChunk | undefined, ChunkMesherError> =>
  Effect.gen(function* () {
    const mesh = yield* mesher(chunk)
    if (mesh === undefined) { return undefined }
    return yield* geometryForChunk(chunk, mesh, options)
  })

/** Remove every chunk in the batch, and count how many. */
const removeChunks = (
  renderer: WorldRenderer,
  removedChunks: ReadonlyArray<ChunkRef>,
  mesher: ChunkMesher,
): Effect.Effect<number> =>
  Effect.gen(function* () {
    let removed = 0
    for (const chunk of removedChunks) {
      yield* mesher.cancel?.(chunk) ?? Effect.void
      yield* renderer.removeChunk(chunkKeyOf(chunk))
      removed += COUNT_STEP
    }
    return removed
  })

const removeTrackedChunks = (
  renderer: WorldRenderer,
  chunks: ReadonlyArray<ChunkRef>,
  mesher: ChunkMesher,
  tracker: ChunkRequestTracker | undefined,
): Effect.Effect<number> => Effect.map(removeChunks(renderer, chunks, mesher), (count) => {
  tracker?.removed(chunks)
  return count
})

const recordChunkResults = (
  tracker: ChunkRequestTracker | undefined,
  faults: ReadonlyArray<ChunkMeshingFault>,
  { statistics, updates }: {
    readonly statistics: ReadonlyMap<ChunkKey, ChunkMeshStatistics>
    readonly updates: ReadonlyArray<ChunkGeometryUpdate>
  },
): void => {
  tracker?.failed(faults)
  tracker?.applied(updates, statistics)
}

const includeLodChanges = (
  changedChunks: ReadonlyArray<ChunkRef>,
  lodChangedChunks: ReadonlyArray<ChunkRef>,
): ReadonlyArray<ChunkRef> => {
  const included = new Set(changedChunks.map(chunkKeyOf))
  const combined = [...changedChunks]
  for (const chunk of lodChangedChunks) {
    const key = chunkKeyOf(chunk)
    if (!included.has(key)) {
      included.add(key)
      combined.push(chunk)
    }
  }
  return combined
}

const lodRefreshForMesher = (mesher: ChunkMesher): {
  readonly changedChunks: ReadonlyArray<ChunkRef>
  readonly faults: ReadonlyArray<SyncFault>
} => {
  if (mesher.refreshLod === undefined) {
    return { changedChunks: [], faults: [] }
  }
  const result = mesher.refreshLod()
  if (Result.isFailure(result)) {
    return { changedChunks: [], faults: [{ chunk: undefined, error: result.failure }] }
  }
  return { changedChunks: result.success, faults: [] }
}

type MutableChunkUpdateResults = {
  deferred: number
  faults: Array<ChunkMeshingFault>
  updates: Array<ChunkGeometryUpdate>
  statistics: Map<ChunkKey, ChunkMeshStatistics>
}

const collectChunkUpdate = (
  results: MutableChunkUpdateResults,
  chunk: ChunkRef,
  result: Result.Result<MeshedChunk | undefined, ChunkMesherError>,
): void => {
  const { faults, updates } = results
  if (Result.isFailure(result)) {
    faults.push({ chunk, error: result.failure })
    return
  }
  if (result.success === undefined) {
    results.deferred += COUNT_STEP
    return
  }
  updates.push(result.success.update)
  results.statistics.set(result.success.update.key, result.success.statistics)
}

/** Mesh every changed chunk, splitting the results into applied updates and a deferred count. */
const meshChangedChunks = (
  changedChunks: ReadonlyArray<ChunkRef>,
  mesher: ChunkMesher,
  options: SyncOptions,
): Effect.Effect<
  {
    readonly updates: ReadonlyArray<ChunkGeometryUpdate>
    readonly deferred: number
    readonly faults: ReadonlyArray<ChunkMeshingFault>
    readonly statistics: ReadonlyMap<ChunkKey, ChunkMeshStatistics>
  }
> =>
  Effect.gen(function* () {
    const results: MutableChunkUpdateResults = { deferred: 0, faults: [], statistics: new Map(), updates: [] }
    const chunkUpdates = yield* Effect.forEach(
      changedChunks,
      (chunk) => Effect.map(Effect.result(meshChangedChunk(chunk, mesher, options)), (result) => ({ chunk, result })),
      { concurrency: mesher.concurrency ?? DEFAULT_MESHER_CONCURRENCY },
    )
    for (const { chunk, result } of chunkUpdates) {
      collectChunkUpdate(results, chunk, result)
    }
    return results
  })

/**
 * Drain once, and bring the scene up to date.
 *
 * REMOVALS ARE APPLIED BEFORE CHANGES, which matters when a coordinate appears
 * in both lists. `ChunkDirtyBatch` does not promise the two are disjoint — an
 * unload followed by a reload inside one frame puts the same coordinate in
 * each — and the batch describes a set of events, not an ordering. Removing
 * first means the surviving state is "loaded", which is what actually happened;
 * the other order leaves the chunk out of the scene until something dirties it
 * again, and nothing will.
 *
 * ONE DRAIN PER CALL. This does not loop until the batch is empty, because
 * meshing a chunk can dirty its neighbours and a loop would have no bound on a
 * frame's work. The next frame drains what this one produced, which is the same
 * coalescing argument the header makes.
 *
 * FOUR PARAMETERS, NOT AN OPTIONS OBJECT: `renderer`, `source` and `mesher`
 * are called positionally from `test/world-sync.test.ts` (dozens of call
 * sites) and `attachWorldRenderer` below; bundling them would be a breaking
 * signature change reaching into a file this lint pass is not scoped to
 * touch. `max-params` is left un-silenced rather than worked around.
 */
const syncWorldWithFaults = (
  renderer: WorldRenderer,
  source: DirtySource,
  mesher: ChunkMesher,
  options: SyncOptions = {},
  tracker?: ChunkRequestTracker,
): Effect.Effect<Readonly<{ readonly report: SyncReport; readonly faults: ReadonlyArray<SyncFault> }>> =>
  Effect.gen(function* () {
    const batch = yield* source.drain

    const removed = yield* removeTrackedChunks(renderer, batch.removed, mesher, tracker)
    const lod = lodRefreshForMesher(mesher)
    const changedChunks = includeLodChanges(batch.changed, lod.changedChunks)
    tracker?.changed(changedChunks)
    const { deferred, faults, statistics, updates } = yield* meshChangedChunks(changedChunks, mesher, options)
    yield* renderer.setChunks(updates)
    recordChunkResults(tracker, faults, { statistics, updates })

    const allFaults: Array<SyncFault> = [...lod.faults, ...faults]
    return { faults: allFaults, report: { deferred, meshed: updates.length, removed } }
  })

export const syncWorld = (
  renderer: WorldRenderer,
  source: DirtySource,
  mesher: ChunkMesher,
  options: SyncOptions = {},
): Effect.Effect<SyncReport, ChunkMesherError> =>
  Effect.map(syncWorldWithFaults(renderer, source, mesher, options), ({ faults, report }) => {
    if (faults.length === EMPTY_GEOMETRY_COUNT) {
      return report
    }
    return { ...report, faults }
  })

type WorkerJob = Readonly<{ chunk: ChunkRef; generation: number }>
type WorkerCompletion = WorkerJob & Readonly<{ result: Result.Result<WorkerPreparation, ChunkMesherError> }>
type WorkerSyncState = {
  readonly current: Map<ChunkKey, number>
  readonly pending: Map<ChunkKey, WorkerJob>
  readonly active: Map<ChunkKey, WorkerJob>
  readonly completed: Array<WorkerCompletion>
  readonly fibers: Map<ChunkKey, Fiber.Fiber<void>>
  readonly limit: number
  generation: number
  closed: boolean
}
type PreparedUpdate = Readonly<{ chunk: ChunkRef; staged: StagedChunkMesh; geometry: MeshedChunk }>

const WORKER_QUEUE_MULTIPLIER = 2

const makeWorkerSyncState = (concurrency: WorkerCount): WorkerSyncState => ({
  active: new Map(), closed: false, completed: [], current: new Map(), fibers: new Map(), generation: 0,
  limit: concurrency * WORKER_QUEUE_MULTIPLIER, pending: new Map(),
})

const prepareUpdate = (
  chunk: ChunkRef,
  staged: StagedChunkMesh,
  options: SyncOptions,
  ready: Array<PreparedUpdate>,
  faults: Array<ChunkMeshingFault>,
): Effect.Effect<void> => Effect.gen(function* () {
  const geometry = yield* Effect.result(geometryForChunk(chunk, staged.mesh, options))
  if (Result.isFailure(geometry)) { faults.push({ chunk, error: geometry.failure }); return }
  ready.push({ chunk, geometry: geometry.success, staged })
})

const queuePartialResult = (
  chunk: ChunkRef,
  generation: number,
  partial: WorkerPreparation,
  state: WorkerSyncState,
  options: SyncOptions,
  ready: Array<PreparedUpdate>,
  faults: Array<ChunkMeshingFault>,
): Effect.Effect<void> => Effect.gen(function* () {
  if (partial._tag === 'prepared') { yield* prepareUpdate(chunk, partial.value, options, ready, faults) }
  if (partial._tag === 'full') { state.pending.set(chunkKeyOf(chunk), { chunk, generation }) }
})

const queueChangedWorkerChunk = (
  chunk: ChunkRef,
  state: WorkerSyncState,
  pipeline: NonNullable<ChunkMesher['workerPipeline']>,
  options: SyncOptions,
  ready: Array<PreparedUpdate>,
  faults: Array<ChunkMeshingFault>,
): Effect.Effect<void> => Effect.gen(function* () {
  const key = chunkKeyOf(chunk)
  const generation = ++state.generation
  state.current.set(key, generation)
  state.pending.delete(key)
  const partial = yield* Effect.result(pipeline.partial(chunk))
  if (Result.isFailure(partial)) { faults.push({ chunk, error: partial.failure }); return }
  yield* queuePartialResult(chunk, generation, partial.success, state, options, ready, faults)
})

const collectPreparedCompletion = (
  completion: WorkerCompletion,
  state: WorkerSyncState,
  options: SyncOptions,
  ready: Array<PreparedUpdate>,
  faults: Array<ChunkMeshingFault>,
): Effect.Effect<void> => Effect.gen(function* () {
  const { chunk, generation, result } = completion
  if (Result.isFailure(result)) { faults.push({ chunk, error: result.failure }); return }
  if (result.success._tag === 'cancelled') { state.pending.set(chunkKeyOf(chunk), { chunk, generation }); return }
  if (result.success._tag === 'prepared') { yield* prepareUpdate(chunk, result.success.value, options, ready, faults) }
})

const collectWorkerCompletion = (
  completion: WorkerCompletion,
  state: WorkerSyncState,
  options: SyncOptions,
  ready: Array<PreparedUpdate>,
  faults: Array<ChunkMeshingFault>,
): Effect.Effect<void> => Effect.gen(function* () {
  const { chunk, generation } = completion
  const key = chunkKeyOf(chunk)
  state.active.delete(key)
  state.fibers.delete(key)
  if (state.current.get(key) !== generation) { return }
  yield* collectPreparedCompletion(completion, state, options, ready, faults)
})

const startWorkerJobs = (state: WorkerSyncState, pipeline: NonNullable<ChunkMesher['workerPipeline']>): Effect.Effect<void> => Effect.gen(function* () {
  for (const [key, job] of state.pending) {
    if (state.active.size >= state.limit) { break }
    if (!state.active.has(key)) {
      state.pending.delete(key)
      state.active.set(key, job)
      const fiber = yield* Effect.forkDetach(Effect.map(Effect.result(pipeline.full(job.chunk)), (result) => {
        if (!state.closed) { state.completed.push({ ...job, result }) }
      }))
      state.fibers.set(key, fiber)
    }
  }
})

type WorkerFrame = {
  readonly faults: Array<ChunkMeshingFault>
  readonly ready: Array<PreparedUpdate>
  readonly lodFaults: ReadonlyArray<SyncFault>
  readonly removed: number
}

const forgetRemovedWorkerChunks = (state: WorkerSyncState, chunks: ReadonlyArray<ChunkRef>): void => {
  for (const chunk of chunks) {
    const key = chunkKeyOf(chunk)
    state.current.delete(key)
    state.pending.delete(key)
  }
}

const collectWorkerCompletions = (
  state: WorkerSyncState,
  options: SyncOptions,
  frame: WorkerFrame,
): Effect.Effect<void> => Effect.gen(function* () {
  for (const completion of state.completed.splice(EMPTY_GEOMETRY_COUNT)) {
    yield* collectWorkerCompletion(completion, state, options, frame.ready, frame.faults)
  }
})

const beginWorkerFrame = (
  renderer: WorldRenderer,
  source: DirtySource,
  mesher: ChunkMesher,
  options: SyncOptions,
  tracker: ChunkRequestTracker,
  state: WorkerSyncState,
  pipeline: NonNullable<ChunkMesher['workerPipeline']>,
): Effect.Effect<WorkerFrame> => Effect.gen(function* () {
  const batch = yield* source.drain
  forgetRemovedWorkerChunks(state, batch.removed)
  const removed = yield* removeTrackedChunks(renderer, batch.removed, mesher, tracker)
  const lod = lodRefreshForMesher(mesher)
  const changed = includeLodChanges(batch.changed, lod.changedChunks.filter((chunk) => {
    const key = chunkKeyOf(chunk)
    return !state.active.has(key) && !state.pending.has(key)
  }))
  tracker.changed(changed)
  const frame: WorkerFrame = { faults: [], lodFaults: lod.faults, ready: [], removed }
  for (const chunk of changed) { yield* queueChangedWorkerChunk(chunk, state, pipeline, options, frame.ready, frame.faults) }
  return frame
})

const applyWorkerFrame = (
  renderer: WorldRenderer,
  tracker: ChunkRequestTracker,
  state: WorkerSyncState,
  frame: WorkerFrame,
): Effect.Effect<Readonly<{ report: SyncReport; faults: ReadonlyArray<SyncFault> }>> => Effect.gen(function* () {
  const updates = frame.ready.map(({ geometry }) => geometry.update)
  yield* renderer.setChunks(updates)
  for (const { staged } of frame.ready) { staged.commit() }
  const statistics = new Map(frame.ready.map(({ geometry }) => [geometry.update.key, geometry.statistics]))
  recordChunkResults(tracker, frame.faults, { statistics, updates })
  const faults: Array<SyncFault> = [...frame.lodFaults, ...frame.faults]
  return { faults, report: { deferred: state.pending.size + state.active.size, meshed: updates.length, removed: frame.removed } }
})

const syncWorkerWorld = (
  renderer: WorldRenderer,
  source: DirtySource,
  mesher: ChunkMesher,
  options: SyncOptions,
  tracker: ChunkRequestTracker,
  state: WorkerSyncState,
  pipeline: NonNullable<ChunkMesher['workerPipeline']>,
): Effect.Effect<Readonly<{ report: SyncReport; faults: ReadonlyArray<SyncFault> }>> => Effect.gen(function* () {
  const frame = yield* beginWorkerFrame(renderer, source, mesher, options, tracker, state, pipeline)
  yield* collectWorkerCompletions(state, options, frame)
  yield* startWorkerJobs(state, pipeline)
  yield* Effect.yieldNow
  yield* collectWorkerCompletions(state, options, frame)
  return yield* applyWorkerFrame(renderer, tracker, state, frame)
})

/** A binary mutex: exactly one permit, so drain/application is atomic with respect to detach. */
const MUTEX_PERMITS = 1

const faultReason = (error: ChunkMesherError): string => {
  if ('reason' in error) {
    const { reason } = error
    return reason
  }
  return ''
}

const faultField = (error: ChunkMesherError): string => {
  if ('field' in error) {
    const { field } = error
    return field
  }
  return ''
}

const renderFaultKey = (fault: Pick<ChunkRenderFault, 'chunk' | 'error'>): string => {
  let chunk = 'stage'
  if (fault.chunk !== undefined) {
    chunk = chunkKeyOf(fault.chunk)
  }
  return `${chunk}:${fault.error._tag}:${faultReason(fault.error)}:${faultField(fault.error)}`
}

const makeRenderFaultQueue = (): Effect.Effect<{
  readonly drain: Effect.Effect<ReadonlyArray<ChunkRenderFault>>
  readonly record: (faults: ReadonlyArray<Readonly<{ readonly chunk: ChunkRef | undefined; readonly error: ChunkMesherError }>>) => Effect.Effect<void>
}> => Effect.gen(function* () {
  const pendingFaults = yield* Ref.make<ReadonlyMap<string, ChunkRenderFault>>(new Map())
  const record = (faults: ReadonlyArray<Readonly<{ readonly chunk: ChunkRef | undefined; readonly error: ChunkMesherError }>>): Effect.Effect<void> =>
    Ref.update(pendingFaults, (current) => {
      const next = new Map(current)
      for (const fault of faults) {
        const key = renderFaultKey(fault)
        const previous = next.get(key)
        if (previous === undefined) {
          next.set(key, { _tag: 'ChunkRenderFault', chunk: fault.chunk, error: fault.error, occurrences: COUNT_STEP })
        } else {
          next.set(key, { ...previous, occurrences: previous.occurrences + COUNT_STEP })
        }
      }
      return next
    })
  const drain = Effect.map(
    Ref.getAndSet(pendingFaults, new Map()),
    (faults) => Array.from(faults.values()),
  )
  return { drain, record }
})

const stopWorkerState = (state: WorkerSyncState, mesher: ChunkMesher): Effect.Effect<void> => Effect.gen(function* () {
  state.closed = true
  state.pending.clear()
  state.current.clear()
  yield* Effect.forEach(state.active.values(), (job) => mesher.cancel?.(job.chunk) ?? Effect.void)
  yield* Fiber.interruptAll(state.fibers.values())
  state.fibers.clear()
  state.active.clear()
  state.completed.length = EMPTY_GEOMETRY_COUNT
})

const makeOptionalWorkerState = (mesher: ChunkMesher): WorkerSyncState | undefined => {
  if (mesher.workerPipeline !== undefined && mesher.concurrency !== undefined) {
    return makeWorkerSyncState(mesher.concurrency)
  }
  return undefined
}

const makeSyncContext = (renderer: WorldRenderer, mesher: ChunkMesher, options: SyncOptions) => ({
  pipeline: mesher.workerPipeline,
  tracker: makeChunkRequestTracker(renderer, options),
  workerState: makeOptionalWorkerState(mesher),
})

/**
 * Attach a renderer to the published mc-worldgen dirty-subscription lifecycle.
 *
 * Updates are deliberately caller-driven: mc-worldgen's contract is a
 * coalescing pull subscription, so a render frame calls `update` once rather
 * than installing a callback that can mesh the same chunk repeatedly between
 * frames. The mutex makes drain/application atomic with respect to detach and
 * prevents concurrent callers from applying newer geometry before older work.
 *
 * FOUR PARAMETERS, NOT AN OPTIONS OBJECT, for the same reason as `syncWorld`
 * above: `chunk-store-mesher.ts` and `test/world-sync.test.ts` call this
 * positionally and are out of this change's scope.
 */
export const attachWorldRenderer = (
  renderer: WorldRenderer,
  store: DirtySubscriptionStore,
  mesher: ChunkMesher,
  options: SyncOptions = {},
): Effect.Effect<WorldRendererAttachment> =>
  Effect.gen(function* () {
    const subscription = yield* store.subscribeDirty
    const isAttached = yield* Ref.make(true)
    const faultQueue = yield* makeRenderFaultQueue()
    const mutex = yield* Semaphore.make(MUTEX_PERMITS)
    const { pipeline, tracker, workerState } = makeSyncContext(renderer, mesher, options)

    const runUpdate = (): Effect.Effect<Readonly<{ report: SyncReport; faults: ReadonlyArray<SyncFault> }>> => {
      if (workerState !== undefined && pipeline !== undefined) {
        return syncWorkerWorld(renderer, subscription, mesher, options, tracker, workerState, pipeline)
      }
      return syncWorldWithFaults(renderer, subscription, mesher, options, tracker)
    }

    const updateIfAttached = (active: boolean): Effect.Effect<SyncReport> =>
      Effect.gen(function* () {
        if (!active) {
          return EMPTY_SYNC_REPORT
        }
        const result = yield* runUpdate()
        yield* faultQueue.record(result.faults)
        return result.report
      })

    const unsubscribeIfWasAttached = (wasAttached: boolean): Effect.Effect<void> => Effect.gen(function* () {
      if (!wasAttached) { return }
      if (workerState !== undefined) { yield* stopWorkerState(workerState, mesher) }
      yield* subscription.unsubscribe
    })

    return {
      attached: Ref.get(isAttached),
      chunkStatistics: (chunk) => Effect.sync(() => tracker.statistics.get(chunkKeyOf(chunk))),
      detach: mutex.withPermits(MUTEX_PERMITS)(Effect.flatMap(Ref.getAndSet(isAttached, false), unsubscribeIfWasAttached)),
      drainFaults: faultQueue.drain,
      observeChunk: (chunk) => observeChunkUpload(renderer, tracker, chunk),
      update: mutex.withPermits(MUTEX_PERMITS)(Effect.flatMap(Ref.get(isAttached), updateIfAttached)),
    }
  })

/**
 * ---------------------------------------------------------------------------
 * Throttling a DirtySource, so one storm of edits does not remesh every
 * dirtied chunk in the same frame
 * ---------------------------------------------------------------------------
 *
 * Lowered from mc-compose's `apps/web/chunk-sync-budget.ts` —
 * not mc-sim's, even though it wraps a `DirtySource`: mc-sim would need to
 * import mc-render's own `chunkKeyOf`/`ChunkRef`/`DirtyBatch`/`DirtySource` to
 * do it, and mc-sim sits UPSTREAM of mc-render (DEPENDENCY_POLICY.md §1) — a
 * sim-to-render import is the cycle that rules it out. mc-sim's own
 * responsibility doc also rules chunk-dirty NOTIFICATION out of its scope
 * (worldgen's `ChunkStore` owns that) and leaves CONSUMING the notification to
 * the renderer, which is this file. `makeBudgetedDirtySource` decorates the
 * same `DirtySource` port `syncWorld` and `attachWorldRenderer` already take —
 * a host wraps the subscription's `DirtySource` in this before handing it to
 * either, and nothing downstream has to know the wrapping happened.
 *
 * WHY A BUDGET AT ALL. mc-worldgen's `ChunkDirtySubscription.drain` coalesces
 * by KEY within one drain (`syncWorld`'s own header: a falling sand column
 * dirties one chunk once per frame, not once per tick), but it does not bound
 * how many DISTINCT chunks one drain can return — a chunk-store flush, a
 * lighting recalculation crossing a wide area, or the very first load can
 * dirty hundreds of chunks in one batch. `syncWorld` has no opinion on how
 * many chunks is too many for one frame, by design (ONE DRAIN PER CALL, no
 * count enforced there — see its own doc comment). This wrapper is where that
 * opinion lives instead, upstream of `syncWorld` rather than inside it.
 *
 * WHY REMOVALS GO FIRST. Same rule `syncWorld` itself applies when a batch
 * contains both a removal and a change for one coordinate (see its own doc
 * comment on why removals apply before changes): `merge` below processes
 * `batch.removed` before `batch.changed`, so a chunk that is both removed and
 * changed within one drain lands in `pendingChanged` — coalescing to
 * "loaded", the state that actually holds. Spending the frame's budget on
 * pending REMOVALS before pending CHANGES, in `drain` below, keeps a chunk
 * actually being unloaded from lingering in the scene behind a queue of
 * unrelated edits.
 *
 * WHY NOTHING IS EVER DROPPED. `merge` only ever MOVES an entry between the
 * two pending maps, or (once spent) out of them; nothing is deleted except by
 * being returned in a batch. Over budget this frame means carried to the
 * next, not lost — the invariant `test/world-sync.test.ts` checks as a
 * property below, across an arbitrary sequence of batches, rather than as one
 * hand-picked example.
 */
export type BudgetedDirtySource = DirtySource & {
  /**
   * Merge a batch in directly, bypassing the wrapped source's own `drain` —
   * for a chunk a host knows is ready (a just-loaded chunk, say) before the
   * underlying subscription next reports it.
   */
  readonly enqueue: (batch: DirtyBatch) => void
}

export type BudgetedDirtySourceInputError = {
  readonly _tag: 'BudgetedDirtySourceInputError'
  readonly reason: 'invalid-frame-budget'
}

export const BudgetedDirtySourceInputErrorSchema: Schema.Codec<BudgetedDirtySourceInputError> = Schema.Struct({
  _tag: Schema.Literal('BudgetedDirtySourceInputError'),
  reason: Schema.Literal('invalid-frame-budget'),
})

type BudgetedDirtySourceResultShape =
  | {
      readonly _tag: 'Success'
      readonly _op: 'Success'
      readonly success: { readonly drain: unknown; readonly enqueue: unknown }
    }
  | {
      readonly _tag: 'Failure'
      readonly _op: 'Failure'
      readonly failure: BudgetedDirtySourceInputError
    }

/** Decode with `onExcessProperty: 'error'` to enforce exact result and error shapes. */
export const BudgetedDirtySourceResultSchema: Schema.Codec<BudgetedDirtySourceResultShape> = Schema.Union([
  Schema.Struct({
    _op: Schema.Literal('Success'),
    _tag: Schema.Literal('Success'),
    success: Schema.Struct({
      drain: Schema.Unknown,
      enqueue: Schema.Unknown,
    }),
  }),
  Schema.Struct({
    _op: Schema.Literal('Failure'),
    _tag: Schema.Literal('Failure'),
    failure: BudgetedDirtySourceInputErrorSchema,
  }),
])

const MIN_UPDATES_PER_FRAME = 1

/** Insertion order is the queue order, so a budget always takes from the front. */
const QUEUE_HEAD = 0

/** Take up to `budget` entries out of `pending`, removing exactly the ones taken. */
const takeBudgeted = (pending: Map<string, ChunkRef>, budget: number): ReadonlyArray<ChunkRef> => {
  const taken = [...pending.values()].slice(QUEUE_HEAD, budget)
  for (const chunk of taken) {
    pending.delete(chunkKeyOf(chunk))
  }
  return taken
}

export const makeBudgetedDirtySource = (
  source: DirtySource,
  maxUpdatesPerFrame: number,
): Result.Result<BudgetedDirtySource, BudgetedDirtySourceInputError> => {
  if (!Number.isInteger(maxUpdatesPerFrame) || maxUpdatesPerFrame < MIN_UPDATES_PER_FRAME) {
    return Result.fail({ _tag: 'BudgetedDirtySourceInputError', reason: 'invalid-frame-budget' })
  }

  const pendingChanged = new Map<string, ChunkRef>()
  const pendingRemoved = new Map<string, ChunkRef>()

  const merge = (batch: DirtyBatch): void => {
    for (const chunk of batch.removed) {
      const key = chunkKeyOf(chunk)
      pendingChanged.delete(key)
      pendingRemoved.set(key, chunk)
    }
    for (const chunk of batch.changed) {
      const key = chunkKeyOf(chunk)
      pendingRemoved.delete(key)
      pendingChanged.set(key, chunk)
    }
  }

  return Result.succeed({
    drain: Effect.gen(function* () {
      merge(yield* source.drain)
      const removed = takeBudgeted(pendingRemoved, maxUpdatesPerFrame)
      const changed = takeBudgeted(pendingChanged, maxUpdatesPerFrame - removed.length)
      return { changed, removed }
    }),
    enqueue: merge,
  })
}
