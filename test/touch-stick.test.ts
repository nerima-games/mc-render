import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import {
  advanceTouchStick,
  resetTouchStick,
  TOUCH_STICK_DEADZONE,
  TOUCH_STICK_IDLE,
  TOUCH_STICK_RADIUS,
  type TouchStickState,
  type TouchStickStep,
} from '../src/application/touch-stick'
import { makeInputService, type InputEvent } from '../src/application/input-service'
import type { TouchLookContactPhase } from '../src/application/browser-input-adapter'
import { defaultBindings } from '../src/domain/input-bindings'

const ORIGIN_X = 100
const ORIGIN_Y = 200
const FINGER = 7
const OTHER_FINGER = 8

const at = (rightward: number, downward: number, identifier: number = FINGER) => ({
  clientX: ORIGIN_X + rightward,
  clientY: ORIGIN_Y + downward,
  identifier,
})

const started = (): TouchStickState => advanceTouchStick(TOUCH_STICK_IDLE, 'start', at(0, 0)).state

const moved = (rightward: number, downward: number, from: TouchStickState = started()): TouchStickStep =>
  advanceTouchStick(from, 'move', at(rightward, downward))

const summary = (events: ReadonlyArray<InputEvent>): ReadonlyArray<string> =>
  events.map((event) => {
    if ('action' in event) {
      return `${event.kind}:${event.action}`
    }
    return event.kind
  })

const FAR = TOUCH_STICK_RADIUS - 1

describe('advanceTouchStick', () => {
  it.effect('places the origin where the finger lands and holds nothing yet', () =>
    Effect.sync(() => {
      const step = advanceTouchStick(TOUCH_STICK_IDLE, 'start', at(0, 0))
      expect(step.events).toStrictEqual([])
      expect(step.state.activeIdentifier).toBe(FINGER)
      expect(step.state.origin).toStrictEqual({ positionX: ORIGIN_X, positionY: ORIGIN_Y })
    }),
  )

  it.effect('maps the eight sectors to one or two move actions', () =>
    Effect.sync(() => {
      const diagonal = 40
      const sectors = [
        [0, -FAR, ['moveForward']],
        [diagonal, -diagonal, ['moveForward', 'moveRight']],
        [FAR, 0, ['moveRight']],
        [diagonal, diagonal, ['moveBackward', 'moveRight']],
        [0, FAR, ['moveBackward']],
        [-diagonal, diagonal, ['moveBackward', 'moveLeft']],
        [-FAR, 0, ['moveLeft']],
        [-diagonal, -diagonal, ['moveForward', 'moveLeft']],
      ] as const
      for (const [rightward, downward, actions] of sectors) {
        expect(moved(rightward, downward).state.actions).toStrictEqual(actions)
      }
    }),
  )

  it.effect('holds nothing up to the deadzone and sprints only past the radius', () =>
    Effect.sync(() => {
      expect(moved(0, -TOUCH_STICK_DEADZONE).state.actions).toStrictEqual([])
      expect(moved(0, -(TOUCH_STICK_DEADZONE + 1)).state.actions).toStrictEqual(['moveForward'])
      expect(moved(0, -TOUCH_STICK_RADIUS).state.actions).toStrictEqual(['moveForward'])
      expect(moved(0, -(TOUCH_STICK_RADIUS + 1)).state.actions).toStrictEqual(['moveForward', 'sprint'])
    }),
  )

  it.effect('emits only the difference between two positions', () =>
    Effect.sync(() => {
      const forward = moved(0, -FAR)
      expect(summary(forward.events)).toStrictEqual(['touchpress:moveForward'])
      expect(moved(0, -FAR, forward.state).events).toStrictEqual([])
      expect(summary(moved(FAR, 0, forward.state).events)).toStrictEqual([
        'touchrelease:moveForward',
        'touchpress:moveRight',
      ])
    }),
  )

  it.effect('releases everything on end and on cancel, whatever the coordinates', () =>
    Effect.sync(() => {
      const sprinting = moved(0, -(TOUCH_STICK_RADIUS + 1)).state
      const phases: ReadonlyArray<TouchLookContactPhase> = ['end', 'cancel']
      for (const phase of phases) {
        const step = advanceTouchStick(sprinting, phase, { ...at(0, 0), clientX: Number.NaN })
        expect(step.state).toStrictEqual(TOUCH_STICK_IDLE)
        expect(summary(step.events)).toStrictEqual(['touchrelease:moveForward', 'touchrelease:sprint'])
      }
    }),
  )

  it.effect('ignores a second finger and an event before any start', () =>
    Effect.sync(() => {
      const held = moved(0, -FAR).state
      const phases: ReadonlyArray<TouchLookContactPhase> = ['start', 'move', 'end', 'cancel']
      for (const phase of phases) {
        const step = advanceTouchStick(held, phase, at(FAR, 0, OTHER_FINGER))
        expect(step.state).toBe(held)
        expect(step.events).toStrictEqual([])
      }
      expect(moved(FAR, 0, TOUCH_STICK_IDLE).state).toBe(TOUCH_STICK_IDLE)
    }),
  )

  it.effect('ignores non-finite coordinates on start and move', () =>
    Effect.sync(() => {
      expect(advanceTouchStick(TOUCH_STICK_IDLE, 'start', at(Number.NaN, 0)).state).toBe(TOUCH_STICK_IDLE)
      const held = moved(0, -FAR).state
      expect(moved(0, Number.POSITIVE_INFINITY, held).state).toBe(held)
    }),
  )

  it.effect('drives the actions InputService reads, and resetTouchStick releases them', () =>
    Effect.gen(function* () {
      const input = yield* makeInputService(defaultBindings())
      const sprinting = moved(0, -(TOUCH_STICK_RADIUS + 1))
      for (const event of sprinting.events) {
        yield* input.dispatch(event)
      }
      expect(yield* input.isActionActive('moveForward')).toBe(true)
      expect(yield* input.isActionActive('sprint')).toBe(true)
      for (const event of resetTouchStick(sprinting.state).events) {
        yield* input.dispatch(event)
      }
      expect(yield* input.isActionActive('moveForward')).toBe(false)
      expect(yield* input.isActionActive('sprint')).toBe(false)
    }),
  )
})
