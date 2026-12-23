import { DeltaTimeSecs, type DomainEvent, type WorldPosition } from '@nerima-games/mc-kernel'
import { Brand } from 'effect'

/**
 * Hit-stop and projectile tracers, as a value the host advances once per frame.
 *
 * Hit-stop freezes rendering only: the host skips `draw` while
 * `isHitStopped` answers true and keeps ticking the simulation.
 */

const HIT_STOP_SECS = 0.06
const TRACER_LIFETIME_SECS = 0.12
const MAX_TRACERS = 32
const MAX_TRACKED_PROJECTILES = 128

export const HIT_FEEDBACK_POLICY: Readonly<{
  hitStopSecs: DeltaTimeSecs
  maxTracers: number
  maxTrackedProjectiles: number
  tracerLifetimeSecs: DeltaTimeSecs
}> = {
  hitStopSecs: DeltaTimeSecs(HIT_STOP_SECS),
  maxTracers: MAX_TRACERS,
  maxTrackedProjectiles: MAX_TRACKED_PROJECTILES,
  tracerLifetimeSecs: DeltaTimeSecs(TRACER_LIFETIME_SECS),
}

type LaunchedEvent = Extract<DomainEvent, { readonly _tag: 'ProjectileLaunched' }>
type ImpactedEvent = Extract<DomainEvent, { readonly _tag: 'ProjectileImpacted' }>
type DamagedEvent = Extract<DomainEvent, { readonly _tag: 'EntityDamaged' }>
type ProjectileKey = LaunchedEvent['projectile']

/** Environmental damage (falling, drowning, starving) is not a hit. */
const COMBAT_CAUSES: ReadonlySet<string> = new Set(['explosion', 'generic', 'mob', 'projectile'])

export type TracerId = Brand.Branded<number, 'TracerId'>
export const TracerId: Brand.Constructor<TracerId> = Brand.nominal<TracerId>()

export type Tracer = Readonly<{
  id: TracerId
  from: WorldPosition
  to: WorldPosition
  remainingSecs: DeltaTimeSecs
}>

export type HitFeedbackState = Readonly<{
  hitStopRemainingSecs: DeltaTimeSecs
  nextTracerId: TracerId
  launches: ReadonlyMap<ProjectileKey, WorldPosition>
  tracers: ReadonlyArray<Tracer>
}>

const NONE = 0
const ONE = 1

export const createHitFeedbackState = (): HitFeedbackState => ({
  hitStopRemainingSecs: DeltaTimeSecs(NONE),
  launches: new Map(),
  nextTracerId: TracerId(NONE),
  tracers: [],
})

const startHitStop = (state: HitFeedbackState): HitFeedbackState => ({
  ...state,
  hitStopRemainingSecs: HIT_FEEDBACK_POLICY.hitStopSecs,
})

const rememberLaunch = (state: HitFeedbackState, event: LaunchedEvent): HitFeedbackState => {
  const launches = new Map(state.launches).set(event.projectile, event.origin)
  for (const oldest of launches.keys()) {
    if (launches.size <= HIT_FEEDBACK_POLICY.maxTrackedProjectiles) {
      break
    }
    launches.delete(oldest)
  }
  return { ...state, launches }
}

const appendTracer = (
  state: HitFeedbackState,
  { from, to }: { readonly from: WorldPosition; readonly to: WorldPosition },
): HitFeedbackState => {
  const tracer: Tracer = {
    from,
    id: state.nextTracerId,
    remainingSecs: HIT_FEEDBACK_POLICY.tracerLifetimeSecs,
    to,
  }
  return {
    ...state,
    nextTracerId: TracerId(state.nextTracerId + ONE),
    tracers: [...state.tracers, tracer].slice(-HIT_FEEDBACK_POLICY.maxTracers),
  }
}

const afterHit = (state: HitFeedbackState, event: ImpactedEvent): HitFeedbackState => {
  if (event.hit._tag === 'Entity') {
    return startHitStop(state)
  }
  return state
}

const traceImpact = (state: HitFeedbackState, event: ImpactedEvent): HitFeedbackState => {
  const next = afterHit(state, event)
  const from = state.launches.get(event.projectile)
  if (from === undefined) {
    return next
  }
  const launches = new Map(state.launches)
  launches.delete(event.projectile)
  if (from.dimension !== event.position.dimension) {
    return { ...next, launches }
  }
  return appendTracer({ ...next, launches }, { from, to: event.position })
}

const applyDamage = (state: HitFeedbackState, event: DamagedEvent): HitFeedbackState => {
  if (COMBAT_CAUSES.has(event.cause)) {
    return startHitStop(state)
  }
  return state
}

/** Events that are not part of combat leave the state unchanged. */
export const applyHitFeedbackEvent = (state: HitFeedbackState, event: DomainEvent): HitFeedbackState => {
  switch (event._tag) {
    case 'EntityDamaged':
      return applyDamage(state, event)
    case 'ShieldBlocked':
      return startHitStop(state)
    case 'ProjectileLaunched':
      return rememberLaunch(state, event)
    case 'ProjectileImpacted':
      return traceImpact(state, event)
    default:
      return state
  }
}

export const advanceHitFeedback = (state: HitFeedbackState, deltaSecs: DeltaTimeSecs): HitFeedbackState => ({
  ...state,
  hitStopRemainingSecs: DeltaTimeSecs(Math.max(NONE, state.hitStopRemainingSecs - deltaSecs)),
  tracers: state.tracers
    .filter((tracer) => tracer.remainingSecs > deltaSecs)
    .map((tracer) => ({ ...tracer, remainingSecs: DeltaTimeSecs(tracer.remainingSecs - deltaSecs) })),
})

export const isHitStopped = (state: HitFeedbackState): boolean => state.hitStopRemainingSecs > NONE
