import { GAMEPLAY_LISTENER_TARGET, type TouchPoint } from '../domain/input-bindings.js'
import type {
  TouchLookContact,
  TouchLookContactPhase,
  TouchLookControllerState,
} from './browser-input-adapter.js'
import type { InputEvent } from './input-service.js'

/** Deflection, in the contact's units, past which the stick also sprints. */
export const TOUCH_STICK_RADIUS = 66

/** Deflection, in the contact's units, up to which the stick holds nothing. */
export const TOUCH_STICK_DEADZONE = 16

const SECTOR_COUNT = 8

/* Sine of 22.5°: an axis joins the direction when the finger is within 67.5° of
   it, which splits the circle into eight equal sectors. */
const AXIS_SHARE = Math.sin(Math.PI / SECTOR_COUNT)

export type TouchStickAction = 'moveForward' | 'moveBackward' | 'moveLeft' | 'moveRight' | 'sprint'

export type TouchStickState = {
  /** The finger that owns the stick, or `null` while the stick is hidden. */
  readonly activeIdentifier: TouchLookControllerState['activeIdentifier']
  /** Where that finger landed. The host draws the stick ring here. */
  readonly origin: TouchPoint
  /** Where that finger is now. The host draws the knob toward here. */
  readonly position: TouchPoint
  /** The actions the stick is holding down. */
  readonly actions: ReadonlyArray<TouchStickAction>
}

const NO_POINT: TouchPoint = { positionX: 0, positionY: 0 }

export const TOUCH_STICK_IDLE: TouchStickState = {
  actions: [],
  activeIdentifier: null,
  origin: NO_POINT,
  position: NO_POINT,
}

export type TouchStickStep = {
  readonly state: TouchStickState
  /** Dispatch these to `InputService`, in order. */
  readonly events: ReadonlyArray<InputEvent>
}

const isFinitePoint = (point: TouchPoint): boolean =>
  Number.isFinite(point.positionX) && Number.isFinite(point.positionY)

const actionsFor = (origin: TouchPoint, position: TouchPoint): ReadonlyArray<TouchStickAction> => {
  const rightward = position.positionX - origin.positionX
  const downward = position.positionY - origin.positionY
  const distance = Math.hypot(rightward, downward)
  if (distance <= TOUCH_STICK_DEADZONE) {
    return []
  }
  const share = distance * AXIS_SHARE
  const candidates: ReadonlyArray<readonly [boolean, TouchStickAction]> = [
    [-downward > share, 'moveForward'],
    [downward > share, 'moveBackward'],
    [-rightward > share, 'moveLeft'],
    [rightward > share, 'moveRight'],
    [distance > TOUCH_STICK_RADIUS, 'sprint'],
  ]
  return candidates.filter(([held]) => held).map(([, action]) => action)
}

const eventsBetween = (
  before: ReadonlyArray<TouchStickAction>,
  after: ReadonlyArray<TouchStickAction>,
): ReadonlyArray<InputEvent> => [
  ...before
    .filter((action) => !after.includes(action))
    .map((action): InputEvent => ({ action, kind: 'touchrelease', target: GAMEPLAY_LISTENER_TARGET })),
  ...after
    .filter((action) => !before.includes(action))
    .map((action): InputEvent => ({ action, kind: 'touchpress', target: GAMEPLAY_LISTENER_TARGET })),
]

/**
 * Hide the stick and release everything it holds.
 *
 * Call it wherever `resetTouchLook` is called: `InputService` drops held input on
 * `blur` and `clearHeld`, and a stick that is not reset with it still believes its
 * directions are down and will not press them again.
 */
export const resetTouchStick = (state: TouchStickState): TouchStickStep => ({
  events: eventsBetween(state.actions, TOUCH_STICK_IDLE.actions),
  state: TOUCH_STICK_IDLE,
})

const startTouchStick = (state: TouchStickState, contact: TouchLookContact): TouchStickStep => {
  const position: TouchPoint = { positionX: contact.clientX, positionY: contact.clientY }
  if (state.activeIdentifier !== null || !isFinitePoint(position)) {
    return { events: [], state }
  }
  return {
    events: [],
    state: { actions: [], activeIdentifier: contact.identifier, origin: position, position },
  }
}

const moveTouchStick = (state: TouchStickState, contact: TouchLookContact): TouchStickStep => {
  const position: TouchPoint = { positionX: contact.clientX, positionY: contact.clientY }
  if (!isFinitePoint(position)) {
    return { events: [], state }
  }
  const actions = actionsFor(state.origin, position)
  return {
    events: eventsBetween(state.actions, actions),
    state: { ...state, actions, position },
  }
}

/**
 * Advance the movement stick by one DOM touch event from the surface the host
 * reserves for it.
 *
 * The first finger to `start` owns the stick and places its origin. Events from
 * other fingers, and coordinates that are not finite, leave the state unchanged.
 */
export const advanceTouchStick = (
  state: TouchStickState,
  phase: TouchLookContactPhase,
  contact: TouchLookContact,
): TouchStickStep => {
  if (phase === 'start') {
    return startTouchStick(state, contact)
  }
  if (contact.identifier !== state.activeIdentifier) {
    return { events: [], state }
  }
  if (phase === 'move') {
    return moveTouchStick(state, contact)
  }
  return resetTouchStick(state)
}
