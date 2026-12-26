import { type QualityPreset, stepQualityPreset } from './post-processing.js'
import { DeltaTimeSecs } from '@nerima-games/mc-kernel'

/** Runtime thresholds for frame-rate driven quality changes. */
export const ADAPTIVE_QUALITY_POLICY = {
  cooldownFrames: 20,
  downgradeBelowFps: 50,
  recoveryAtOrAboveFps: 57,
  sustainedFrames: 20,
} as const

const SUSTAINED_SLOW_SECS = 2
const COUNTED_FRAME_SECS = 0.5

/**
 * How long slow frames may last before the preset is lowered without waiting for
 * 20 of them. One frame counts for at most `countedFrameSecs`, so a single long
 * stall cannot lower the preset.
 */
export const ADAPTIVE_QUALITY_TIME_POLICY: {
  readonly countedFrameSecs: DeltaTimeSecs
  readonly sustainedSecs: DeltaTimeSecs
} = {
  countedFrameSecs: DeltaTimeSecs(COUNTED_FRAME_SECS),
  sustainedSecs: DeltaTimeSecs(SUSTAINED_SLOW_SECS),
}

const ZERO_QUALITY_FRAMES = 0
const ONE_QUALITY_FRAME = 1
const NO_SLOW_TIME = DeltaTimeSecs(ZERO_QUALITY_FRAMES)

export type AdaptiveQualityState = {
  readonly overBudgetFrames: number
  readonly cooldownFramesRemaining: number
  /** Present once the host records frame times with `recordAdaptiveFrameTime`. */
  readonly slowFrameSecs?: DeltaTimeSecs
}

export type AdaptiveQualityChange = 'downgrade' | 'recover' | 'none'

export type AdaptiveQualityResult = {
  readonly state: AdaptiveQualityState
  readonly preset: QualityPreset
  readonly change: AdaptiveQualityChange
}

export const createAdaptiveQualityState = (): AdaptiveQualityState => ({
  cooldownFramesRemaining: ZERO_QUALITY_FRAMES,
  overBudgetFrames: ZERO_QUALITY_FRAMES,
})

const noAdaptiveQualityChange = (preset: QualityPreset): AdaptiveQualityResult => ({
  change: 'none',
  preset,
  state: createAdaptiveQualityState(),
})

const downgradeTo = (preset: QualityPreset): AdaptiveQualityResult => ({
  change: 'downgrade',
  preset,
  state: {
    cooldownFramesRemaining: ADAPTIVE_QUALITY_POLICY.cooldownFrames,
    overBudgetFrames: ZERO_QUALITY_FRAMES,
  },
})

const advanceOverBudgetQuality = (
  state: AdaptiveQualityState,
  preset: QualityPreset,
): AdaptiveQualityResult => {
  const overBudgetFrames = Math.min(
    ADAPTIVE_QUALITY_POLICY.sustainedFrames,
    state.overBudgetFrames + ONE_QUALITY_FRAME,
  )
  const lowerPreset = stepQualityPreset(preset, 'lower')
  if (overBudgetFrames < ADAPTIVE_QUALITY_POLICY.sustainedFrames || lowerPreset === preset) {
    return {
      change: 'none',
      preset,
      state: { cooldownFramesRemaining: ZERO_QUALITY_FRAMES, overBudgetFrames },
    }
  }

  return downgradeTo(lowerPreset)
}

const advanceRecoveryQuality = (preset: QualityPreset): AdaptiveQualityResult => {
  const higherPreset = stepQualityPreset(preset, 'higher')
  if (higherPreset === preset) {
    return noAdaptiveQualityChange(preset)
  }

  return {
    change: 'recover',
    preset: higherPreset,
    state: {
      cooldownFramesRemaining: ADAPTIVE_QUALITY_POLICY.cooldownFrames,
      overBudgetFrames: ZERO_QUALITY_FRAMES,
    },
  }
}

const advanceFrameRateQuality = (
  state: AdaptiveQualityState,
  preset: QualityPreset,
  fps: number,
): AdaptiveQualityResult => {
  if (!Number.isFinite(fps) || fps < ZERO_QUALITY_FRAMES) {
    return noAdaptiveQualityChange(preset)
  }

  if (fps < ADAPTIVE_QUALITY_POLICY.downgradeBelowFps) {
    return advanceOverBudgetQuality(state, preset)
  }

  if (fps >= ADAPTIVE_QUALITY_POLICY.recoveryAtOrAboveFps) {
    return advanceRecoveryQuality(preset)
  }

  return noAdaptiveQualityChange(preset)
}

const isSlowFrame = (frameSecs: DeltaTimeSecs): boolean =>
  frameSecs * ADAPTIVE_QUALITY_POLICY.downgradeBelowFps > ONE_QUALITY_FRAME

/**
 * Record how long one frame took, before `advanceAdaptiveQuality` for that frame.
 *
 * Slow frames in a row add up, and a frame at 50 FPS or faster starts the sum
 * again. Nothing is recorded during the cooldown.
 */
export const recordAdaptiveFrameTime = (
  state: AdaptiveQualityState,
  frameSecs: DeltaTimeSecs,
): AdaptiveQualityState => {
  if (state.cooldownFramesRemaining > ZERO_QUALITY_FRAMES) {
    return state
  }
  if (!isSlowFrame(frameSecs)) {
    return { ...state, slowFrameSecs: NO_SLOW_TIME }
  }
  const { slowFrameSecs = NO_SLOW_TIME } = state
  const total = slowFrameSecs + Math.min(frameSecs, ADAPTIVE_QUALITY_TIME_POLICY.countedFrameSecs)
  return {
    ...state,
    slowFrameSecs: DeltaTimeSecs(Math.min(total, ADAPTIVE_QUALITY_TIME_POLICY.sustainedSecs)),
  }
}

/**
 * Advance the frame-rate policy by one observed frame.
 *
 * The preset is lowered after 20 consecutive frames below 50 FPS, or after 2
 * seconds of consecutive slow frames when the host records frame times, which
 * comes first only below about 10 FPS. Recovery is one preset at 57 FPS or
 * above. Either change suppresses further changes for the next 20 observations.
 */
export const advanceAdaptiveQuality = (
  state: AdaptiveQualityState,
  preset: QualityPreset,
  fps: number,
): AdaptiveQualityResult => {
  if (state.cooldownFramesRemaining > ZERO_QUALITY_FRAMES) {
    return {
      change: 'none',
      preset,
      state: {
        cooldownFramesRemaining: state.cooldownFramesRemaining - ONE_QUALITY_FRAME,
        overBudgetFrames: ZERO_QUALITY_FRAMES,
      },
    }
  }

  const { slowFrameSecs = NO_SLOW_TIME } = state
  const lowerPreset = stepQualityPreset(preset, 'lower')
  if (slowFrameSecs >= ADAPTIVE_QUALITY_TIME_POLICY.sustainedSecs && lowerPreset !== preset) {
    return downgradeTo(lowerPreset)
  }

  const result = advanceFrameRateQuality(state, preset, fps)
  if (result.change !== 'none' || !('slowFrameSecs' in state)) {
    return result
  }
  return { ...result, state: { ...result.state, slowFrameSecs } }
}
