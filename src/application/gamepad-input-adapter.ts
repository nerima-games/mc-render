import {
  DEFAULT_GAMEPAD_BINDINGS,
  type GamepadAxesInputError,
  type GamepadBindings,
  type GamepadSnapshot,
  ZERO_GAMEPAD_AXES,
  gamepadButtonForIndex,
  gamepadButtonIsPressed,
  normalizeGamepadAxes,
} from '../domain/gamepad-input.js'
import { Effect, Result } from 'effect'
import { GAMEPLAY_LISTENER_TARGET, type InputAction } from '../domain/input-bindings.js'
import type { InputServiceApi } from './input-service.js'

export type GamepadSource = () => ReadonlyArray<GamepadSnapshot | null>

export type GamepadInputAdapter = {
  readonly poll: Effect.Effect<void, GamepadAxesInputError>
  readonly reset: Effect.Effect<void>
}

const firstConnected = (pads: ReadonlyArray<GamepadSnapshot | null>): GamepadSnapshot | undefined =>
  pads.find((pad): pad is GamepadSnapshot => pad !== null && pad.connected)

/** Shared "no binding" result so call sites never spell the `undefined` literal. */
const NO_BOUND_GAMEPAD_ACTION: InputAction | undefined = undefined
const FIRST_BUTTON_INDEX = 0

const bindingForButtonIndex = (
  index: number,
  bindings: GamepadBindings,
): InputAction | undefined => {
  const button = gamepadButtonForIndex(index)
  if (Result.isFailure(button)) {
    return NO_BOUND_GAMEPAD_ACTION
  }
  return bindings[button.success]
}

/** Which dispatch `kind` a button's press-state transition produces, if any. */
const gamepadButtonEdge = (
  wasPressed: boolean,
  isPressed: boolean,
): 'gamepadpress' | 'gamepadrelease' | undefined => {
  if (isPressed && !wasPressed) {
    return 'gamepadpress'
  }
  if (!isPressed && wasPressed) {
    return 'gamepadrelease'
  }
  return
}

type GamepadButtonEdgeDispatch = {
  readonly action: InputAction | undefined
  readonly input: InputServiceApi
  readonly isPressed: boolean
  readonly wasPressed: boolean
}

const dispatchGamepadButtonEdge = (params: GamepadButtonEdgeDispatch): Effect.Effect<void> => {
  const { action, input, isPressed, wasPressed } = params
  const edgeKind = gamepadButtonEdge(wasPressed, isPressed)
  if (typeof action !== 'undefined' && typeof edgeKind !== 'undefined') {
    return input.dispatch({ action, kind: edgeKind, target: GAMEPLAY_LISTENER_TARGET })
  }
  return Effect.void
}

type GamepadButtonPollContext = {
  readonly bindings: GamepadBindings
  readonly input: InputServiceApi
  readonly pad: GamepadSnapshot
  readonly previousButtons: boolean[]
}

const pressedActions = (bindings: GamepadBindings, buttons: ReadonlyArray<boolean>): Set<InputAction> => {
  const actions = new Set<InputAction>()
  buttons.forEach((pressed, index) => {
    const action = bindingForButtonIndex(index, bindings)
    if (pressed && action !== undefined) { actions.add(action) }
  })
  return actions
}

const processGamepadButtons = (context: GamepadButtonPollContext): Effect.Effect<void> =>
  Effect.gen(function* processButtons() {
    const { bindings, input, pad, previousButtons } = context
    const currentButtons = Array.from(pad.buttons, gamepadButtonIsPressed)
    const previousActions = pressedActions(bindings, previousButtons)
    const currentActions = pressedActions(bindings, currentButtons)
    for (const action of new Set([...previousActions, ...currentActions])) {
      yield* dispatchGamepadButtonEdge({ action, input, isPressed: currentActions.has(action), wasPressed: previousActions.has(action) })
    }
    previousButtons.splice(FIRST_BUTTON_INDEX, previousButtons.length, ...currentButtons)
  })

export const makeGamepadInputAdapter = (
  input: InputServiceApi,
  source: GamepadSource,
  bindings: GamepadBindings = DEFAULT_GAMEPAD_BINDINGS,
): GamepadInputAdapter => {
  const previousButtons: boolean[] = []

  const reset = Effect.gen(function* resetGamepadState() {
    const releasedActions = new Set<InputAction>()
    for (let index = 0; index < previousButtons.length; index++) {
      const action = bindingForButtonIndex(index, bindings)
      if (previousButtons[index] && typeof action !== 'undefined' && !releasedActions.has(action)) {
        releasedActions.add(action)
        yield* input.dispatch({ action, kind: 'gamepadrelease', target: GAMEPLAY_LISTENER_TARGET })
      }
    }
    previousButtons.length = 0
    yield* input.dispatch({ axes: ZERO_GAMEPAD_AXES, kind: 'gamepadtick' })
  })

  return {
    poll: Effect.gen(function* pollGamepad() {
      const pad = firstConnected(source())
      if (typeof pad === 'undefined') {
        yield* reset
        return
      }

      const axes = normalizeGamepadAxes(pad.axes)
      if (Result.isFailure(axes)) {
        return yield* Effect.fail(axes.failure)
      }
      yield* input.dispatch({ axes: axes.success, kind: 'gamepadtick' })

      yield* processGamepadButtons({ bindings, input, pad, previousButtons })
    }),
    reset,
  }
}
