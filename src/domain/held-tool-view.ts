import { Brand, Result, Schema } from 'effect'
import type { InteractionRadians, InteractionUnitValue } from './interaction-visuals.js'
import { type MapPixel, mapPixelRgba } from './map-palette.js'

const SCHEMA_ZERO = 0
export type HeldToolCoordinate = Brand.Branded<number, 'HeldToolCoordinate'>
export type HeldToolDimension = Brand.Branded<string, 'HeldToolDimension'>
export type HeldToolMapScale = Brand.Branded<number, 'HeldToolMapScale'>
export type HeldToolMapPixel = Brand.Branded<number, 'HeldToolMapPixel'>
export type HeldToolRadians = Brand.Branded<number, 'HeldToolRadians'>
export type FovScale = Brand.Branded<number, 'FovScale'>
export type SensitivityScale = Brand.Branded<number, 'SensitivityScale'>
export const HeldToolCoordinateSchema: Schema.Codec<HeldToolCoordinate, number> = Schema.Finite.pipe(Schema.brand('HeldToolCoordinate'))
export const HeldToolDimensionSchema: Schema.Codec<HeldToolDimension, string> = Schema.String.pipe(Schema.brand('HeldToolDimension'))
export const HeldToolMapScaleSchema: Schema.Codec<HeldToolMapScale, number> = Schema.Int.check(Schema.isBetween({ maximum: 4, minimum: 0 })).pipe(Schema.brand('HeldToolMapScale'))
export const HeldToolMapPixelSchema: Schema.Codec<HeldToolMapPixel, number> = Schema.Int.check(Schema.isBetween({ maximum: 247, minimum: 0 })).pipe(Schema.brand('HeldToolMapPixel'))
export const HeldToolRadiansSchema: Schema.Codec<HeldToolRadians, number> = Schema.Finite.pipe(Schema.brand('HeldToolRadians'))
export const HeldToolBearingSchema: Schema.Codec<InteractionRadians, number> = Schema.Finite.pipe(Schema.brand('InteractionRadians'))
export const HeldToolDayFractionSchema: Schema.Codec<InteractionUnitValue, number> = Schema.Finite.check(Schema.isBetween({ maximum: 1, minimum: 0 })).pipe(Schema.brand('InteractionUnitValue'))
export const FovScaleSchema: Schema.Codec<FovScale, number> = Schema.Finite.check(Schema.isGreaterThan(SCHEMA_ZERO)).pipe(Schema.brand('FovScale'))
export const SensitivityScaleSchema: Schema.Codec<SensitivityScale, number> = Schema.Finite.check(Schema.isGreaterThan(SCHEMA_ZERO)).pipe(Schema.brand('SensitivityScale'))
type PointValue = Readonly<{ x: HeldToolCoordinate; z: HeldToolCoordinate }>
type PointInput = Readonly<{ x: number; z: number }>
export type HeldToolView =
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'map'; map: Readonly<{ center: PointValue; dimension?: HeldToolDimension | undefined; scale: HeldToolMapScale; pixels: ReadonlyArray<HeldToolMapPixel | null> }>; player: PointValue; playerDimension?: HeldToolDimension | undefined }>
  | Readonly<{ kind: 'compass'; compass: Readonly<{ kind: 'target'; bearingRadians: InteractionRadians }> | Readonly<{ kind: 'spinning' }> }>
  | Readonly<{ kind: 'clock'; clock: Readonly<{ kind: 'time'; dayFraction: InteractionUnitValue }> | Readonly<{ kind: 'spinning' }> }>
  | Readonly<{ kind: 'spyglass'; active: boolean }>
type HeldToolViewInput =
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'map'; map: Readonly<{ center: PointInput; dimension?: string | undefined; scale: number; pixels: ReadonlyArray<number | null> }>; player: PointInput; playerDimension?: string | undefined }>
  | Readonly<{ kind: 'compass'; compass: Readonly<{ kind: 'target'; bearingRadians: number }> | Readonly<{ kind: 'spinning' }> }>
  | Readonly<{ kind: 'clock'; clock: Readonly<{ kind: 'time'; dayFraction: number }> | Readonly<{ kind: 'spinning' }> }>
  | Readonly<{ kind: 'spyglass'; active: boolean }>
const pointSchema: Schema.Codec<PointValue, PointInput> = Schema.Struct({ x: HeldToolCoordinateSchema, z: HeldToolCoordinateSchema })
export const HeldToolViewSchema: Schema.Codec<HeldToolView, HeldToolViewInput> = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('none') }),
  Schema.Struct({ kind: Schema.Literal('map'), map: Schema.Struct({ center: pointSchema, dimension: Schema.optional(HeldToolDimensionSchema), pixels: Schema.Array(Schema.NullOr(HeldToolMapPixelSchema)), scale: HeldToolMapScaleSchema }), player: pointSchema, playerDimension: Schema.optional(HeldToolDimensionSchema) }),
  Schema.Struct({ compass: Schema.Union([Schema.Struct({ bearingRadians: HeldToolBearingSchema, kind: Schema.Literal('target') }), Schema.Struct({ kind: Schema.Literal('spinning') })]), kind: Schema.Literal('compass') }),
  Schema.Struct({ clock: Schema.Union([Schema.Struct({ dayFraction: HeldToolDayFractionSchema, kind: Schema.Literal('time') }), Schema.Struct({ kind: Schema.Literal('spinning') })]), kind: Schema.Literal('clock') }),
  Schema.Struct({ active: Schema.Boolean, kind: Schema.Literal('spyglass') }),
])
export type HeldToolViewEncoded = Schema.Codec.Encoded<typeof HeldToolViewSchema>
export type FovScaleEncoded = Schema.Codec.Encoded<typeof FovScaleSchema>

export const SPYGLASS_SCALE = 0.1
const NEUTRAL_SCALE = 1
type HeldToolPixelsError = Readonly<{ kind: 'invalid-held-tool' }>
const invalid = (): HeldToolPixelsError => ({ kind: 'invalid-held-tool' })
export const spyglassPresentation = (input: unknown): Result.Result<Readonly<{ fovScale: FovScale; sensitivityScale: SensitivityScale; vignette: boolean }>, HeldToolPixelsError> => {
  const active = Schema.decodeUnknownResult(Schema.Boolean)(input)
  if (Result.isFailure(active)) { return Result.fail(invalid()) }
  let scale = NEUTRAL_SCALE
  if (active.success) { scale = SPYGLASS_SCALE }
  return Result.succeed({ fovScale: Schema.decodeUnknownSync(FovScaleSchema)(scale), sensitivityScale: Schema.decodeUnknownSync(SensitivityScaleSchema)(scale), vignette: active.success })
}

export const HELD_TOOL_SIDE = 128
const PIXELS = HELD_TOOL_SIDE * HELD_TOOL_SIDE
const CHANNELS = 4
const ZERO = 0
const ONE = 1
const TWO = 2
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
  if (view.map.pixels.length !== PIXELS) { return Result.fail(invalid()) }
  let index = ZERO
  for (const pixel of view.map.pixels) {
    if (pixel !== null) { data.set(mapPixelRgba(Brand.nominal<MapPixel>()(pixel)), index * CHANNELS) }
    index += ONE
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
  let front = color(COLOR_COMPASS)
  if (view.kind === 'clock') { front = color(COLOR_CLOCK) }
  paintDisc(data)
  drawLine(data, { angle, length: LONG_NEEDLE, rgba: front })
  drawLine(data, { angle: angle + Math.PI, length: SHORT_NEEDLE, rgba: color(COLOR_NEEDLE_BACK) })
  return Result.succeed(undefined)
}

const paintHeldTool = (view: HeldToolView, spinRadians: HeldToolRadians): Result.Result<Uint8Array, HeldToolPixelsError> => {
  const data = new Uint8Array(PIXELS * CHANNELS)
  if (view.kind === 'spyglass' && !view.active) { paintSpyglass(data) }
  if (view.kind === 'map') { return Result.map(paintMap(data, view), () => data) }
  if (view.kind === 'compass' || view.kind === 'clock') { return Result.map(paintDial(data, view, spinRadians), () => data) }
  return Result.succeed(data)
}

export const heldToolPixels = (input: unknown, spinInput: unknown): Result.Result<Uint8Array, HeldToolPixelsError> => {
  const decodedView = Schema.decodeUnknownResult(HeldToolViewSchema)(input)
  const decodedSpin = Schema.decodeUnknownResult(HeldToolRadiansSchema)(spinInput)
  if (Result.isFailure(decodedView) || Result.isFailure(decodedSpin)) { return Result.fail(invalid()) }
  return paintHeldTool(decodedView.success, decodedSpin.success)
}
