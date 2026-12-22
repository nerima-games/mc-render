import { describe, expect, it } from '@effect/vitest'
import { DeltaTimeSecs, DomainEventSchema, type DomainEvent } from '@nerima-games/mc-kernel'
import { Schema } from 'effect'
import { particleRequestForDomainEvent } from '../src/application/particle-event-adapter.js'
import {
  HIT_FEEDBACK_POLICY,
  advanceHitFeedback,
  applyHitFeedbackEvent,
  createHitFeedbackState,
  isHitStopped,
} from '../src/domain/hit-feedback.js'

const event = (value: unknown): DomainEvent => Schema.decodeUnknownSync(DomainEventSchema)(value)
const at = (x: number, dimension = 'overworld') => ({ dimension, x, y: 2, z: 3 })

const damaged = (cause: string) =>
  event({ _tag: 'EntityDamaged', tick: 1, entity: 'mob-1', position: at(1), amount: 2, cause })
const launched = (projectile: string, dimension = 'overworld') =>
  event({
    _tag: 'ProjectileLaunched',
    tick: 1,
    projectile,
    shooter: 'player-1',
    origin: at(0, dimension),
    initialVelocity: { x: 1, y: 0, z: 0 },
  })
const impacted = (projectile: string, hit: unknown = { _tag: 'Entity', entity: 'mob-1' }) =>
  event({ _tag: 'ProjectileImpacted', tick: 2, projectile, position: at(8), hit })
const blockHit = { _tag: 'Block', address: { dimension: 'overworld', position: { x: 8, y: 2, z: 3 } } }

const apply = (...events: ReadonlyArray<DomainEvent>) =>
  events.reduce(applyHitFeedbackEvent, createHitFeedbackState())

describe('hit feedback', () => {
  it('produces particles, hit-stop and a tracer for a ranged hit', () => {
    const state = apply(launched('arrow-1'), impacted('arrow-1'), damaged('projectile'))

    expect(particleRequestForDomainEvent(damaged('projectile'))).toMatchObject({ kind: 'entity-hit' })
    expect(isHitStopped(state)).toBe(true)
    expect(state.tracers).toStrictEqual([
      { from: at(0), id: 0, remainingSecs: HIT_FEEDBACK_POLICY.tracerLifetimeSecs, to: at(8) },
    ])
    expect(state.launches.size).toBe(0)
  })

  it('stops for combat damage and shield blocks only', () => {
    for (const cause of ['explosion', 'generic', 'mob', 'projectile']) {
      expect(isHitStopped(apply(damaged(cause))), cause).toBe(true)
    }
    expect(isHitStopped(apply(damaged('fall')))).toBe(false)
    expect(isHitStopped(apply(event({
      _tag: 'ShieldBlocked', tick: 1, defender: 'player-1', position: at(1), blockedAmount: 2,
    })))).toBe(true)
    const unrelated = event({ _tag: 'LevelUp', tick: 1, entity: 'player-1', position: at(1), level: 2 })
    const initial = createHitFeedbackState()
    expect(applyHitFeedbackEvent(initial, unrelated)).toBe(initial)
  })

  it('traces a block hit without stopping, and skips unmatched or cross-dimension impacts', () => {
    const blockImpact = apply(launched('arrow-1'), impacted('arrow-1', blockHit))
    expect(isHitStopped(blockImpact)).toBe(false)
    expect(blockImpact.tracers).toHaveLength(1)

    expect(apply(impacted('unknown')).tracers).toStrictEqual([])
    const crossed = apply(launched('arrow-1', 'nether'), impacted('arrow-1'))
    expect(crossed.tracers).toStrictEqual([])
    expect(crossed.launches.size).toBe(0)
  })

  it('expires hit-stop and tracers as time passes', () => {
    const state = apply(launched('arrow-1'), impacted('arrow-1'))
    const afterStop = advanceHitFeedback(state, DeltaTimeSecs(HIT_FEEDBACK_POLICY.hitStopSecs))
    expect(isHitStopped(afterStop)).toBe(false)
    expect(afterStop.tracers).toHaveLength(1)
    expect(advanceHitFeedback(afterStop, DeltaTimeSecs(HIT_FEEDBACK_POLICY.tracerLifetimeSecs)).tracers)
      .toStrictEqual([])
  })

  it('bounds remembered projectiles and live tracers, dropping the oldest', () => {
    const ids = Array.from({ length: HIT_FEEDBACK_POLICY.maxTrackedProjectiles + 1 }, (_, index) => `a-${index}`)
    const launches = apply(...ids.map((id) => launched(id))).launches
    expect(launches.size).toBe(HIT_FEEDBACK_POLICY.maxTrackedProjectiles)
    expect([...launches.keys()]).not.toContain('a-0')

    const count = HIT_FEEDBACK_POLICY.maxTracers + 1
    const traced = apply(...ids.slice(0, count).flatMap((id) => [launched(id), impacted(id)]))
    expect(traced.tracers).toHaveLength(HIT_FEEDBACK_POLICY.maxTracers)
    expect(traced.tracers[0]?.id).toBe(1)
  })
})
