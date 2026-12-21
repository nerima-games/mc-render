import { mapPixel, mapPixelRgba } from './map-palette.js'
import { Result } from 'effect'

export type HeldToolView =
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'map'; map: Readonly<{ center: Readonly<{ x: number; z: number }>; dimension?: string | undefined; scale: number; pixels: ReadonlyArray<number | null> }>; player: Readonly<{ x: number; z: number }>; playerDimension?: string | undefined }>
  | Readonly<{ kind: 'compass'; compass: Readonly<{ kind: 'target'; bearingRadians: number }> | Readonly<{ kind: 'spinning' }> }>
  | Readonly<{ kind: 'clock'; clock: Readonly<{ kind: 'time'; dayFraction: number }> | Readonly<{ kind: 'spinning' }> }>
  | Readonly<{ kind: 'spyglass'; active: boolean }>

export const SPYGLASS_SCALE = 0.1
const NEUTRAL_SCALE = 1
export const spyglassPresentation = (active: boolean): Readonly<{ fovScale: number; sensitivityScale: number; vignette: boolean }> => {
  if (active) { return { fovScale: SPYGLASS_SCALE, sensitivityScale: SPYGLASS_SCALE, vignette: true } }
  return { fovScale: NEUTRAL_SCALE, sensitivityScale: NEUTRAL_SCALE, vignette: false }
}

export const HELD_TOOL_SIDE = 128
const PIXELS = HELD_TOOL_SIDE * HELD_TOOL_SIDE
const CHANNELS = 4
const ZERO = 0
const ONE = 1
const TWO = 2
const FOUR = 4
const MARKER_RADIUS = 2
const CENTER = 64
const DISC_RADIUS = 56
const RIM_RADIUS = 50
const LONG_NEEDLE = 43
const SHORT_NEEDLE = 30
const BODY_TOP = 38
const BODY_BOTTOM = 90
const BODY_LEFT = 42
const BODY_RIGHT = 86
const BODY_INNER_LEFT = 48
const BODY_INNER_RIGHT = 80
const RED_SHIFT = 16
const GREEN_SHIFT = 8
const BYTE_MASK = 255
const COLOR_WHITE = 0xffffff
const COLOR_RIM = 0x624c2c
const COLOR_FACE = 0xded2aa
const COLOR_COMPASS = 0xd21e1e
const COLOR_CLOCK = 0xf0a414
const COLOR_NEEDLE_BACK = 0x323232
const COLOR_SPYGLASS_EDGE = 0x825c25
const COLOR_SPYGLASS_BODY = 0xcaa04d
type Color = readonly [number, number, number, number]
type Point = Readonly<{ x: number; y: number }>
type MapView = Extract<HeldToolView, { kind: 'map' }>
type DialView = Extract<HeldToolView, { kind: 'compass' | 'clock' }>
type HeldToolPixelsError = Readonly<{ kind: 'invalid-held-tool' }>
const invalid = (): HeldToolPixelsError => ({ kind: 'invalid-held-tool' })
const color = (value: number): Color => [(value >> RED_SHIFT) & BYTE_MASK, (value >> GREEN_SHIFT) & BYTE_MASK, value & BYTE_MASK, BYTE_MASK]

const setPixel = (data: Uint8Array, point: Point, rgba: Color): void => {
  if (point.x < ZERO || point.x >= HELD_TOOL_SIDE || point.y < ZERO || point.y >= HELD_TOOL_SIDE) { return }
  data.set(rgba, (point.y * HELD_TOOL_SIDE + point.x) * CHANNELS)
}

const drawLine = (data: Uint8Array, input: Readonly<{ angle: number; length: number; rgba: Color }>): void => {
  for (let step = ZERO; step < input.length; step += ONE) {
    setPixel(data, { x: Math.round(CENTER + Math.sin(input.angle) * step), y: Math.round(CENTER - Math.cos(input.angle) * step) }, input.rgba)
  }
}

const paintSpyglass = (data: Uint8Array): void => {
  const edge = color(COLOR_SPYGLASS_EDGE)
  const body = color(COLOR_SPYGLASS_BODY)
  for (let y = BODY_TOP; y < BODY_BOTTOM; y += ONE) {
    for (let x = BODY_LEFT; x < BODY_RIGHT; x += ONE) {
      let rgba = body
      if (x < BODY_INNER_LEFT || x >= BODY_INNER_RIGHT) { rgba = edge }
      setPixel(data, { x, y }, rgba)
    }
  }
}

const validMap = (view: MapView): boolean => view.map.pixels.length === PIXELS &&
  Number.isInteger(view.map.scale) && view.map.scale >= ZERO && view.map.scale <= FOUR &&
  Number.isFinite(view.map.center.x) && Number.isFinite(view.map.center.z) &&
  Number.isFinite(view.player.x) && Number.isFinite(view.player.z)

const paintMapPixel = (data: Uint8Array, value: number | null | undefined, index: number): Result.Result<void, HeldToolPixelsError> => {
  if (value === null) { return Result.succeed(undefined) }
  const pixel = mapPixel(value)
  if (Result.isFailure(pixel)) { return Result.fail(invalid()) }
  data.set(mapPixelRgba(pixel.success), index * CHANNELS)
  return Result.succeed(undefined)
}

const paintMarker = (data: Uint8Array, view: MapView): void => {
  const blocksPerPixel = TWO ** view.map.scale
  const x = Math.floor((view.player.x - view.map.center.x) / blocksPerPixel + CENTER)
  const y = Math.floor((view.player.z - view.map.center.z) / blocksPerPixel + CENTER)
  const white = color(COLOR_WHITE)
  for (let offset = -MARKER_RADIUS; offset <= MARKER_RADIUS; offset += ONE) {
    setPixel(data, { x: x + offset, y }, white)
    setPixel(data, { x, y: y + offset }, white)
  }
}

const paintMap = (data: Uint8Array, view: MapView): Result.Result<void, HeldToolPixelsError> => {
  if (!validMap(view)) { return Result.fail(invalid()) }
  for (let index = ZERO; index < PIXELS; index += ONE) {
    const result = paintMapPixel(data, view.map.pixels[index], index)
    if (Result.isFailure(result)) { return Result.fail(result.failure) }
  }
  if (view.playerDimension !== undefined && view.playerDimension === view.map.dimension) { paintMarker(data, view) }
  return Result.succeed(undefined)
}

const dialAngle = (view: DialView, spin: number): number => {
  if (view.kind === 'compass') {
    if (view.compass.kind === 'target') { return view.compass.bearingRadians }
    return spin
  }
  if (view.clock.kind === 'time') { return view.clock.dayFraction * Math.PI * TWO }
  return spin
}

const validDial = (view: DialView, angle: number): boolean => Number.isFinite(angle) &&
  (view.kind !== 'clock' || view.clock.kind !== 'time' || (view.clock.dayFraction >= ZERO && view.clock.dayFraction <= ONE))

const paintDisc = (data: Uint8Array): void => {
  const rim = color(COLOR_RIM)
  const face = color(COLOR_FACE)
  for (let y = ZERO; y < HELD_TOOL_SIDE; y += ONE) {
    for (let x = ZERO; x < HELD_TOOL_SIDE; x += ONE) {
      const radius = Math.hypot(x - CENTER, y - CENTER)
      let rgba = face
      if (radius > RIM_RADIUS) { rgba = rim }
      if (radius <= DISC_RADIUS) { setPixel(data, { x, y }, rgba) }
    }
  }
}

const paintDial = (data: Uint8Array, view: DialView, spin: number): Result.Result<void, HeldToolPixelsError> => {
  const angle = dialAngle(view, spin)
  if (!validDial(view, angle)) { return Result.fail(invalid()) }
  let front = color(COLOR_COMPASS)
  if (view.kind === 'clock') { front = color(COLOR_CLOCK) }
  paintDisc(data)
  drawLine(data, { angle, length: LONG_NEEDLE, rgba: front })
  drawLine(data, { angle: angle + Math.PI, length: SHORT_NEEDLE, rgba: color(COLOR_NEEDLE_BACK) })
  return Result.succeed(undefined)
}

export const heldToolPixels = (view: HeldToolView, spinRadians: number): Result.Result<Uint8Array, HeldToolPixelsError> => {
  const data = new Uint8Array(PIXELS * CHANNELS)
  if (!Number.isFinite(spinRadians)) { return Result.fail(invalid()) }
  if (view.kind === 'spyglass' && !view.active) { paintSpyglass(data) }
  if (view.kind === 'map') { return Result.map(paintMap(data, view), () => data) }
  if (view.kind === 'compass' || view.kind === 'clock') { return Result.map(paintDial(data, view, spinRadians), () => data) }
  return Result.succeed(data)
}
