import { describe, expect, it } from '@effect/vitest'
import { DeltaTimeSecs } from '@nerima-games/mc-kernel'
import { Effect } from 'effect'
import * as FastCheck from 'fast-check'
import {
  ADAPTIVE_QUALITY_POLICY,
  advanceAdaptiveQuality,
  createAdaptiveQualityState,
  recordAdaptiveFrameTime,
} from '../src/domain/adaptive-quality'
import { type QualityPreset, stepQualityPreset } from '../src/domain/post-processing'

describe('adaptive quality preset steps', () => {
  it.effect('moves exactly one step and stays within the preset range', () =>
    Effect.sync(() => {
      expect(stepQualityPreset('low', 'lower')).toBe('low')
      expect(stepQualityPreset('medium', 'lower')).toBe('low')
      expect(stepQualityPreset('high', 'higher')).toBe('ultra')
      expect(stepQualityPreset('ultra', 'higher')).toBe('ultra')
    }),
  )
})

describe('frame-rate adaptive quality', () => {
  it.effect('uses the proposed thresholds and cooldown', () =>
    Effect.sync(() => {
      expect(ADAPTIVE_QUALITY_POLICY).toStrictEqual({
        downgradeBelowFps: 50,
        recoveryAtOrAboveFps: 60,
        sustainedFrames: 20,
        cooldownFrames: 20,
      })
    }),
  )

  it.effect('downgrades one step after 20 consecutive frames below 50 FPS', () =>
    Effect.sync(() => {
      let state = createAdaptiveQualityState()
      const preset = 'ultra' as const
      for (let frame = 1; frame < ADAPTIVE_QUALITY_POLICY.sustainedFrames; frame += 1) {
        const result = advanceAdaptiveQuality(state, preset, 49.99)
        expect(result.change, `frame ${String(frame)}`).toBe('none')
        expect(result.preset, `frame ${String(frame)}`).toBe('ultra')
        const { state: nextState } = result
        state = nextState
      }

      const result = advanceAdaptiveQuality(state, preset, 49.99)
      expect(result.change).toBe('downgrade')
      expect(result.preset).toBe('high')
      expect(result.state).toStrictEqual({ overBudgetFrames: 0, cooldownFramesRemaining: 20 })
    }),
  )

  it.effect('does not count separated over-budget frames as sustained', () =>
    Effect.sync(() => {
      let state = createAdaptiveQualityState()
      for (let frame = 0; frame < 19; frame += 1) {
        const { state: nextState } = advanceAdaptiveQuality(state, 'high', 49)
        state = nextState
      }
      const result = advanceAdaptiveQuality(state, 'high', 50)
      expect(result.change).toBe('none')
      expect(result.preset).toBe('high')
      expect(result.state).toStrictEqual(createAdaptiveQualityState())
    }),
  )

  it.effect('holds changes for 20 frames after a transition, then can downgrade again', () =>
    Effect.sync(() => {
      const first = advanceAdaptiveQuality(createAdaptiveQualityState(), 'medium', 60)
      let { state, preset } = first
      expect(first.change).toBe('recover')
      expect(preset).toBe('high')
      for (let frame = 0; frame < ADAPTIVE_QUALITY_POLICY.cooldownFrames; frame += 1) {
        const cooling = advanceAdaptiveQuality(state, preset, 0)
        expect(cooling.change).toBe('none')
        expect(cooling.preset).toBe('high')
        const { state: nextState, preset: nextPreset } = cooling
        state = nextState
        preset = nextPreset
      }

      expect(state.cooldownFramesRemaining).toBe(0)
      for (let frame = 0; frame < ADAPTIVE_QUALITY_POLICY.sustainedFrames - 1; frame += 1) {
        const pending = advanceAdaptiveQuality(state, preset, 49)
        expect(pending.change).toBe('none')
        const { state: nextState } = pending
        state = nextState
      }
      const second = advanceAdaptiveQuality(state, preset, 49)
      expect(second.change).toBe('downgrade')
      expect(second.preset).toBe('medium')
    }),
  )

  it.effect('recovers one step at 60 FPS and starts the same cooldown', () =>
    Effect.sync(() => {
      const result = advanceAdaptiveQuality(
        { overBudgetFrames: 8, cooldownFramesRemaining: 0 },
        'medium',
        60,
      )
      expect(result.change).toBe('recover')
      expect(result.preset).toBe('high')
      expect(result.state).toStrictEqual({ overBudgetFrames: 0, cooldownFramesRemaining: 20 })
    }),
  )

  it.effect('recovers one step at 59.94 FPS', () =>
    Effect.sync(() => {
      const result = advanceAdaptiveQuality(createAdaptiveQualityState(), 'medium', 59.94)
      expect(result.change).toBe('recover')
      expect(result.preset).toBe('high')
    }),
  )

  it.effect('holds the top preset and treats 50 to below 60 FPS as the hysteresis band', () =>
    Effect.sync(() => {
      const atTop = advanceAdaptiveQuality(createAdaptiveQualityState(), 'ultra', 60)
      expect(atTop.change).toBe('none')
      expect(atTop.preset).toBe('ultra')

      const inBand = advanceAdaptiveQuality({ overBudgetFrames: 12, cooldownFramesRemaining: 0 }, 'high', 50)
      expect(inBand.change).toBe('none')
      expect(inBand.state).toStrictEqual(createAdaptiveQualityState())
    }),
  )

  it.effect('does not downgrade below low quality', () =>
    Effect.sync(() => {
      let state = createAdaptiveQualityState()
      for (let frame = 0; frame < ADAPTIVE_QUALITY_POLICY.sustainedFrames; frame += 1) {
        const result = advanceAdaptiveQuality(state, 'low', 49)
        expect(result.change).toBe('none')
        expect(result.preset).toBe('low')
        const { state: nextState } = result
        state = nextState
      }
      expect(state.overBudgetFrames).toBe(ADAPTIVE_QUALITY_POLICY.sustainedFrames)
    }),
  )

  it.effect('resets the over-budget window for invalid frame rates', () =>
    Effect.sync(() => {
      const partial = { overBudgetFrames: 11, cooldownFramesRemaining: 0 }
      for (const fps of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
        const result = advanceAdaptiveQuality(partial, 'high', fps)
        expect(result.change).toBe('none')
        expect(result.state).toStrictEqual(createAdaptiveQualityState())
      }
    }),
  )
})

type Played = { readonly preset: QualityPreset; readonly changes: ReadonlyArray<string> }

const AVERAGED_FRAMES = 10

const averageFps = (recent: ReadonlyArray<number>): number => {
  if (recent.length < AVERAGED_FRAMES) {
    return Number.NaN
  }
  return AVERAGED_FRAMES / recent.reduce((total, each) => total + each, 0)
}

/** Plays frame times the way the host does: a ten-frame average, unknown until ten frames exist. */
const play = (start: QualityPreset, frames: ReadonlyArray<number>, recorded: boolean): Played => {
  let state = createAdaptiveQualityState()
  let preset = start
  const changes: Array<string> = []
  for (const [index, secs] of frames.entries()) {
    const fps = averageFps(frames.slice(Math.max(0, index + 1 - AVERAGED_FRAMES), index + 1))
    if (recorded) {
      state = recordAdaptiveFrameTime(state, DeltaTimeSecs(secs))
    }
    const { change, preset: nextPreset, state: nextState } = advanceAdaptiveQuality(state, preset, fps)
    if (change !== 'none') {
      changes.push(`${String(index + 1)} ${change} ${nextPreset}`)
    }
    state = nextState
    preset = nextPreset
  }
  return { preset, changes }
}

const repeated = (count: number, secs: number): ReadonlyArray<number> => Array.from({ length: count }, () => secs)

describe('adaptive quality on elapsed slow time', () => {
  it.effect('lowers the preset when slow frames reach two seconds, not just before', () =>
    Effect.sync(() => {
      expect(play('high', [0.5, 0.5, 0.5, 0.49], true).changes).toStrictEqual([])
      expect(play('high', [0.5, 0.5, 0.5, 0.5], true).changes).toStrictEqual(['4 downgrade medium'])
    }),
  )

  it.effect('counts at most half a second per frame, so one stall changes nothing', () =>
    Effect.sync(() => {
      expect(play('high', [30, ...repeated(9, 0.016)], true).changes).toStrictEqual([])
      expect(play('high', repeated(3, 30), true).changes).toStrictEqual([])
      expect(play('high', repeated(4, 30), true).changes).toStrictEqual(['4 downgrade medium'])
    }),
  )

  it.effect('starts the sum again after a frame at 50 FPS, but not after a slightly slower one', () =>
    Effect.sync(() => {
      expect(play('high', [0.5, 0.5, 0.5, 0.02, 0.5, 0.5, 0.5], true).changes).toStrictEqual([])
      expect(play('high', [0.5, 0.5, 0.5, 0.021, 0.5], true).changes).toStrictEqual(['5 downgrade medium'])
    }),
  )

  it.effect('lowers a slow machine after 4 frames instead of 29', () =>
    Effect.sync(() => {
      const slow = repeated(29, 0.6)
      expect(play('high', slow, false).changes).toStrictEqual(['29 downgrade medium'])
      expect(play('high', slow, true).changes[0]).toBe('4 downgrade medium')
    }),
  )

  it.effect('waits out the cooldown before a second step', () =>
    Effect.sync(() => {
      expect(play('high', repeated(28, 0.6), true).changes).toStrictEqual(['4 downgrade medium', '28 downgrade low'])
    }),
  )

  it.effect('never goes below the lowest preset', () =>
    Effect.sync(() => {
      expect(play('low', repeated(60, 0.6), true)).toStrictEqual({ preset: 'low', changes: [] })
    }),
  )

  it.effect('lets whichever limit comes first decide', () =>
    Effect.sync(() => {
      const after = (count: number, secs: number) => {
        let state = createAdaptiveQualityState()
        for (let frame = 1; frame <= count; frame += 1) {
          state = recordAdaptiveFrameTime(state, DeltaTimeSecs(secs))
          const { change, state: nextState } = advanceAdaptiveQuality(state, 'high', 1 / secs)
          if (change !== 'none') {
            return frame
          }
          state = nextState
        }
        return undefined
      }
      expect(after(40, 0.125)).toBe(16)
      expect(after(40, 0.09)).toBe(ADAPTIVE_QUALITY_POLICY.sustainedFrames)
    }),
  )

  it.effect('changes nothing for a machine whose frames all take at most 1/15 s', () =>
    Effect.sync(() => {
      const preset = FastCheck.constantFrom<QualityPreset>('low', 'medium', 'high', 'ultra')
      const frames = FastCheck.array(
        FastCheck.tuple(FastCheck.integer({ min: 1, max: 60 }), FastCheck.double({ min: 0.001, max: 1 / 15, noNaN: true })),
        { minLength: 1, maxLength: 6 },
      ).map((runs) => runs.flatMap(([count, secs]) => repeated(count, secs)))
      FastCheck.assert(FastCheck.property(preset, frames, (start, played) => {
        expect(play(start, played, true)).toStrictEqual(play(start, played, false))
      }), { numRuns: 500 })
    }),
  )
})
