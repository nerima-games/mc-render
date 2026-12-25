import {
  type BlockId,
  BlockIdSchema,
  type EntityId,
  EntityIdSchema,
  type WorldPosition,
  WorldPositionSchema,
  blockTypeOfId,
} from '@nerima-games/mc-kernel'
import { Brand, Context, Effect, Layer, Result, Schema } from 'effect'
import {
  MAX_PARTICLE_LIFETIME_SECS,
  MAX_PARTICLE_SPEED_M_PER_SECOND,
  MAX_PARTICLE_WORLD_COORDINATE,
  PARTICLE_LIFETIME_SECS,
  type ParticleFrameSnapshot,
  ParticleFrameSnapshotSchema,
  type ParticlePool,
  type ParticlePoolInputError,
  type ParticlePoolOptions,
  type ParticleSpawnSpecEncoded,
  makeParticlePool,
  spawnParticle,
} from '../domain/particle-pool.js'
import { type UvOrigin, tileUvOrigin } from '../domain/texture-atlas.js'
import { TILE_BY_BLOCK_NAME } from '../domain/block-texture-map.js'

/** Supported host-triggered presentation effects. */
export const PARTICLE_KINDS = [
  'block-break',
  'entity-hit',
  'explosion',
  'fire',
  'level-up',
  'smoke',
  'water-splash',
] as const

export type ParticleKind = (typeof PARTICLE_KINDS)[number]

const PARTICLE_REQUEST_REJECTED = 0
const PARTICLE_REQUEST_ACCEPTED = 1
const PARTICLE_LOOP_STEP = 1

/** An opaque, near-white tile: each kind's tint decides the colour a particle shows. */
const PLAIN_TILE_ORIGIN = Result.getOrThrow(tileUvOrigin(TILE_BY_BLOCK_NAME.calcite.top))

/** The plain tile also stands in for air, whose tile is fully transparent, and for unregistered ids. */
const tileOriginFor = (block: BlockId | undefined): UvOrigin => {
  if (block === undefined) {
    return PLAIN_TILE_ORIGIN
  }
  const blockType = Result.getOrThrow(blockTypeOfId(block))
  if (blockType === undefined || blockType === 'air') {
    return PLAIN_TILE_ORIGIN
  }
  return Result.getOrThrow(tileUvOrigin(TILE_BY_BLOCK_NAME[blockType].side))
}

const isParticleWorldPosition = (position: WorldPosition): boolean =>
  Math.max(Math.abs(position.x), Math.abs(position.y), Math.abs(position.z)) <= MAX_PARTICLE_WORLD_COORDINATE

const isParticleSpeed = (x: number, y: number, z: number): boolean =>
  Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) &&
  Math.hypot(x, y, z) <= MAX_PARTICLE_SPEED_M_PER_SECOND

export const ParticleKindSchema: Schema.Codec<ParticleKind> = Schema.Literals(PARTICLE_KINDS)

export type ParticleColorChannel = Brand.Branded<number, 'ParticleColorChannel'>

export const ParticleColorChannelSchema: Schema.Codec<ParticleColorChannel, number> = Schema.Finite
  .check(Schema.isBetween({ maximum: 1, minimum: 0 }))
  .pipe(Schema.brand('ParticleColorChannel'))

export type ParticleColor = Readonly<{
  readonly red: ParticleColorChannel
  readonly green: ParticleColorChannel
  readonly blue: ParticleColorChannel
}>

export const ParticleColorSchema: Schema.Codec<ParticleColor, Readonly<{
  readonly red: number
  readonly green: number
  readonly blue: number
}>> = Schema.Struct({
  blue: ParticleColorChannelSchema,
  green: ParticleColorChannelSchema,
  red: ParticleColorChannelSchema,
})

export type ParticleDirection = Brand.Branded<Readonly<{
  readonly x: number
  readonly y: number
  readonly z: number
}>, 'ParticleDirection'>

export const ParticleDirectionSchema: Schema.Codec<ParticleDirection, Readonly<{
  readonly x: number
  readonly y: number
  readonly z: number
}>> = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  z: Schema.Finite,
}).pipe(Schema.brand('ParticleDirection'))

export type ParticleLifetimeSeconds = Brand.Branded<number, 'ParticleLifetimeSeconds'>

export const ParticleLifetimeSecondsSchema: Schema.Codec<ParticleLifetimeSeconds, number> = Schema.Finite
  .check(Schema.isBetween({ maximum: MAX_PARTICLE_LIFETIME_SECS, minimum: Number.MIN_VALUE }))
  .pipe(Schema.brand('ParticleLifetimeSeconds'))

export type ParticleRequest = Readonly<{
  readonly kind: ParticleKind
  readonly position: WorldPosition
  /** The block whose texture the particles show; without it they use a plain pale tile. */
  readonly block?: BlockId | undefined
  readonly color?: ParticleColor | undefined
  readonly lifetimeSeconds?: ParticleLifetimeSeconds | undefined
  readonly direction?: ParticleDirection | undefined
  readonly followEntity?: EntityId | undefined
}>

type ParticleRequestEncoded = Readonly<{
  readonly kind: ParticleKind
  readonly position: Schema.Codec.Encoded<typeof WorldPositionSchema>
  readonly block?: Schema.Codec.Encoded<typeof BlockIdSchema> | undefined
  readonly color?: Schema.Codec.Encoded<typeof ParticleColorSchema> | undefined
  readonly lifetimeSeconds?: Schema.Codec.Encoded<typeof ParticleLifetimeSecondsSchema> | undefined
  readonly direction?: Schema.Codec.Encoded<typeof ParticleDirectionSchema> | undefined
  readonly followEntity?: Schema.Codec.Encoded<typeof EntityIdSchema> | undefined
}>

export type ParticleKindDefaults = Readonly<{
  readonly color: Readonly<{ readonly red: number; readonly green: number; readonly blue: number }>
  readonly baseSpeedMPerSecond: number
  readonly particleCount: number
  readonly lifetimeSeconds: number
}>

export const PARTICLE_KIND_DEFAULTS: Readonly<Record<ParticleKind, ParticleKindDefaults>> = {
  'block-break': {
    baseSpeedMPerSecond: 2,
    color: { blue: 1, green: 1, red: 1 },
    lifetimeSeconds: PARTICLE_LIFETIME_SECS,
    particleCount: 6,
  },
  'entity-hit': {
    baseSpeedMPerSecond: 1.5,
    color: { blue: 0.25, green: 0.35, red: 1 },
    lifetimeSeconds: PARTICLE_LIFETIME_SECS,
    particleCount: 4,
  },
  explosion: {
    baseSpeedMPerSecond: 3,
    color: { blue: 0.2, green: 0.55, red: 1 },
    lifetimeSeconds: PARTICLE_LIFETIME_SECS,
    particleCount: 16,
  },
  fire: {
    baseSpeedMPerSecond: 1.2,
    color: { blue: 0.05, green: 0.36, red: 1 },
    lifetimeSeconds: 0.45,
    particleCount: 4,
  },
  'level-up': {
    baseSpeedMPerSecond: 1,
    color: { blue: 0.4, green: 1, red: 0.45 },
    lifetimeSeconds: PARTICLE_LIFETIME_SECS,
    particleCount: 8,
  },
  smoke: {
    baseSpeedMPerSecond: 0.2,
    color: { blue: 0.55, green: 0.55, red: 0.55 },
    lifetimeSeconds: 0.9,
    particleCount: 3,
  },
  'water-splash': {
    baseSpeedMPerSecond: 2,
    color: { blue: 1, green: 0.75, red: 0.35 },
    lifetimeSeconds: 0.35,
    particleCount: 8,
  },
}

export type ParticleServiceApi = {
  readonly spawn: (request: ParticleRequest) => Effect.Effect<
    typeof PARTICLE_REQUEST_REJECTED | typeof PARTICLE_REQUEST_ACCEPTED,
    ParticlePoolInputError
  >
}

const ParticleServiceBase: Context.ServiceClass<
  ParticleService,
  'mc-render/application/ParticleService',
  ParticleServiceApi
> = Context.Service<ParticleService, ParticleServiceApi>()('mc-render/application/ParticleService')

export class ParticleService extends ParticleServiceBase {}

const ParticleServicePoolAccessBase: Context.ServiceClass<
  ParticleServicePoolAccess,
  'mc-render/application/ParticlePoolAccess',
  ParticlePool
> = Context.Service<ParticleServicePoolAccess, ParticlePool>()('mc-render/application/ParticlePoolAccess')

/** Internal companion service so production composition shares the layer-owned pool. */
export class ParticleServicePoolAccess extends ParticleServicePoolAccessBase {}

export type ParticleServiceForPoolOptions = Readonly<{
  readonly renderContext: () => ParticleFrameSnapshot
}>

export type ParticleServiceLiveOptions = Readonly<{
  readonly pool?: ParticlePoolOptions | undefined
  readonly renderContext?: (() => ParticleFrameSnapshot) | undefined
}>

const isParticleRequestParticleSafe = (request: ParticleRequest): boolean => {
  const { direction, position } = request
  if (!isParticleWorldPosition(position)) {
    return false
  }
  if (direction === undefined) {
    return true
  }
  const speed = PARTICLE_KIND_DEFAULTS[request.kind].baseSpeedMPerSecond
  return isParticleSpeed(direction.x * speed, direction.y * speed, direction.z * speed)
}

export const ParticleRequestSchema: Schema.Codec<ParticleRequest, ParticleRequestEncoded> = Schema.Struct({
  block: Schema.optional(BlockIdSchema),
  color: Schema.optional(ParticleColorSchema),
  direction: Schema.optional(ParticleDirectionSchema),
  followEntity: Schema.optional(EntityIdSchema),
  kind: ParticleKindSchema,
  lifetimeSeconds: Schema.optional(ParticleLifetimeSecondsSchema),
  position: WorldPositionSchema,
}).check(Schema.makeFilter<ParticleRequest>((request) =>
  isParticleRequestParticleSafe(request) || 'Particle positions, velocities, and lifetime must stay within supported bounds'
))

const EMPTY_RENDER_CONTEXT: ParticleFrameSnapshot = { dimension: 'overworld', entities: [] }
const renderContextOrDefault = (
  readContext: (() => ParticleFrameSnapshot) | undefined,
): (() => ParticleFrameSnapshot) => {
  if (typeof readContext !== 'undefined') {
    return readContext
  }
  return () => EMPTY_RENDER_CONTEXT
}

const decodeParticleFrameSnapshot = Schema.decodeUnknownResult(ParticleFrameSnapshotSchema, {
  onExcessProperty: 'error',
})

const followLinkFor = (
  request: ParticleRequest,
  context: ParticleFrameSnapshot,
): ParticleSpawnSpecEncoded['follow'] => {
  const entityId: EntityId | undefined = request.followEntity
  if (entityId === undefined) {
    return undefined
  }
  for (const entity of context.entities) {
    if (entity.id === entityId) {
      return {
        id: entity.id,
        x: entity.feetPosition.x,
        y: entity.feetPosition.y,
        z: entity.feetPosition.z,
      }
    }
  }
  return undefined
}

const velocityFor = (
  direction: ParticleDirection | undefined,
  speed: number,
): ParticleSpawnSpecEncoded['velocity'] => {
  if (direction === undefined) {
    return undefined
  }
  return {
    x: direction.x * speed,
    y: direction.y * speed,
    z: direction.z * speed,
  }
}

const particleSpawnSpecFor = (
  request: ParticleRequest,
  defaults: ParticleKindDefaults,
  follow: ParticleSpawnSpecEncoded['follow'],
): ParticleSpawnSpecEncoded => {
  const { direction, position } = request
  const tileOrigin = tileOriginFor(request.block)
  const velocity = velocityFor(direction, defaults.baseSpeedMPerSecond)
  return {
    dimension: position.dimension,
    follow,
    lifetimeSecs: request.lifetimeSeconds ?? defaults.lifetimeSeconds,
    positionX: position.x,
    positionY: position.y,
    positionZ: position.z,
    tint: request.color ?? defaults.color,
    uvU: tileOrigin.u,
    uvV: tileOrigin.v,
    velocity,
  }
}

const spawnParticles = (
  pool: ParticlePool,
  spawn: ParticleSpawnSpecEncoded,
  requestedCount: number,
): Result.Result<
  typeof PARTICLE_REQUEST_REJECTED | typeof PARTICLE_REQUEST_ACCEPTED,
  ParticlePoolInputError
> => {
  const count = Math.min(requestedCount, pool.capacity)
  let accepted = false
  for (let particle = 0; particle < count; particle += PARTICLE_LOOP_STEP) {
    const result = spawnParticle(pool, spawn)
    if (Result.isFailure(result)) {
      return Result.fail(result.failure)
    }
    accepted = result.success || accepted
  }
  if (accepted) {
    return Result.succeed(PARTICLE_REQUEST_ACCEPTED)
  }
  return Result.succeed(PARTICLE_REQUEST_REJECTED)
}

const spawnParticleRequest = (
  pool: ParticlePool,
  request: ParticleRequest,
  context: ParticleFrameSnapshot,
): Result.Result<
  typeof PARTICLE_REQUEST_REJECTED | typeof PARTICLE_REQUEST_ACCEPTED,
  ParticlePoolInputError
> => {
  if (request.position.dimension !== context.dimension) {
    return Result.succeed(PARTICLE_REQUEST_REJECTED)
  }

  const follow = followLinkFor(request, context)
  if (request.followEntity !== undefined && follow === undefined) {
    return Result.succeed(PARTICLE_REQUEST_REJECTED)
  }

  const defaults = PARTICLE_KIND_DEFAULTS[request.kind]
  const spawn = particleSpawnSpecFor(request, defaults, follow)
  return spawnParticles(pool, spawn, defaults.particleCount)
}

const makeParticleService = (
  pool: ParticlePool,
  readRenderContext: () => ParticleFrameSnapshot,
): ParticleServiceApi => ({
  spawn: (request) => Effect.suspend(() => {
    const decoded = Schema.decodeUnknownResult(ParticleRequestSchema, {
      onExcessProperty: 'error',
    })(request)
    if (Result.isFailure(decoded)) {
      return Effect.fail({
        _tag: 'ParticlePoolInputError',
        operation: 'request',
        reason: 'invalid-request',
      } satisfies ParticlePoolInputError)
    }
    return Effect.try({
      catch: () => ({
        _tag: 'ParticlePoolInputError',
        operation: 'render-context',
        reason: 'render-context-failed',
      } satisfies ParticlePoolInputError),
      try: () => decodeParticleFrameSnapshot(readRenderContext()),
    }).pipe(Effect.flatMap((context) => {
      if (Result.isFailure(context)) {
        return Effect.fail({
          _tag: 'ParticlePoolInputError',
          operation: 'render-context',
          reason: 'invalid-frame',
        } satisfies ParticlePoolInputError)
      }
      return Effect.fromResult(spawnParticleRequest(pool, decoded.success, context.success))
    }))
  }),
})

export const ParticleServiceForPool = (
  pool: ParticlePool,
  options: ParticleServiceForPoolOptions,
): Layer.Layer<ParticleService | ParticleServicePoolAccess> =>
  Layer.succeedContext(Context.make(
    ParticleService,
    makeParticleService(pool, options.renderContext),
  ).pipe(Context.add(ParticleServicePoolAccess, pool)))

export const ParticleServiceLive = (
  options: ParticleServiceLiveOptions = {},
): Layer.Layer<ParticleService | ParticleServicePoolAccess, ParticlePoolInputError> =>
  Layer.unwrap(Effect.gen(function* () {
    const pool = yield* Effect.fromResult(makeParticlePool(options.pool))
    return ParticleServiceForPool(pool, {
      renderContext: renderContextOrDefault(options.renderContext),
    })
  }))
