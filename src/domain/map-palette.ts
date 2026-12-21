import { Brand, Result, Schema } from 'effect'

export type MapPixel = Brand.Branded<number, 'MapPixel'>
export type MapRgba = readonly [number, number, number, number]
export type MapPixelError = Readonly<{ kind: 'invalid-map-pixel'; value: unknown }>

const HEX_BASE = 16
const RED_SHIFT = 16
const GREEN_SHIFT = 8
const BYTE_MASK = 255
const BASE_COLORS_HEX = [
  '7fb238',
  'f7e9a3',
  'c7c7c7',
  'ff0000',
  'a0a0ff',
  'a7a7a7',
  '007c00',
  'ffffff',
  'a4a8b8',
  '976d4d',
  '707070',
  '4040ff',
  '8f7748',
  'fffcf5',
  'd87f33',
  'b24cd8',
  '6699d8',
  'e5e533',
  '7fcc19',
  'f27fa5',
  '4c4c4c',
  '999999',
  '4c7f99',
  '7f3fb2',
  '334cb2',
  '664c33',
  '667f33',
  '993333',
  '191919',
  'faee4d',
  '5cdbd5',
  '4a80ff',
  '00d93a',
  '815631',
  '700200',
  'd1b1a1',
  '9f5224',
  '95576c',
  '706c8a',
  'ba8524',
  '677535',
  'a04d4e',
  '392923',
  '876b62',
  '575c5c',
  '7a4958',
  '4c3e5c',
  '4c3223',
  '4c522a',
  '8e3c2e',
  '251610',
  'bd3031',
  '943f61',
  '5c191d',
  '167e86',
  '3a8e8c',
  '562c3e',
  '14b485',
  '646464',
  'd8af93',
  '7fa796',
] as const
const decodeBaseColor = (color: string): readonly [number, number, number] => {
  const value = Number.parseInt(color, HEX_BASE)
  return [(value >> RED_SHIFT) & BYTE_MASK, (value >> GREEN_SHIFT) & BYTE_MASK, value & BYTE_MASK]
}
export const MAP_BASE_COLORS: ReadonlyArray<readonly [number, number, number] | null> = [
  null, ...BASE_COLORS_HEX.map(decodeBaseColor),
]

const SHADE_LOW = 180
const SHADE_NORMAL = 220
const SHADE_HIGH = 255
const SHADE_LOWEST = 135
const SHADE_COUNT = 4
const SHADE_INDEX_LOW = 0
const SHADE_INDEX_NORMAL = 1
const SHADE_INDEX_HIGH = 2
const FIRST_PIXEL = 0
const ONE = 1
const GREEN_INDEX = 1
const BLUE_INDEX = 2
const ALPHA_OPAQUE = 255
export const MapPixelSchema: Schema.Codec<MapPixel, number> = Schema.Int.check(Schema.isBetween({ maximum: MAP_BASE_COLORS.length * SHADE_COUNT - ONE, minimum: FIRST_PIXEL })).pipe(Schema.brand('MapPixel'))
const MapChannelSchema: Schema.Codec<number> = Schema.Int.check(Schema.isBetween({ maximum: BYTE_MASK, minimum: FIRST_PIXEL }))
export const MapRgbaSchema: Schema.Codec<MapRgba> = Schema.Tuple([MapChannelSchema, MapChannelSchema, MapChannelSchema, MapChannelSchema])
export const MapPixelErrorSchema: Schema.Codec<MapPixelError> = Schema.Struct({ kind: Schema.Literal('invalid-map-pixel'), value: Schema.Unknown })
export type MapPixelEncoded = Schema.Codec.Encoded<typeof MapPixelSchema>
export type MapRgbaEncoded = Schema.Codec.Encoded<typeof MapRgbaSchema>
export type MapPixelErrorEncoded = Schema.Codec.Encoded<typeof MapPixelErrorSchema>
const TRANSPARENT: MapRgba = [FIRST_PIXEL, FIRST_PIXEL, FIRST_PIXEL, FIRST_PIXEL]
export const MAP_SHADE_MULTIPLIERS: readonly [number, number, number, number] = [SHADE_LOW, SHADE_NORMAL, SHADE_HIGH, SHADE_LOWEST]

export const mapPixel = (value: unknown): Result.Result<MapPixel, MapPixelError> => {
  const decoded = Schema.decodeUnknownResult(MapPixelSchema)(value)
  if (Result.isFailure(decoded)) {
    return Result.fail({ kind: 'invalid-map-pixel', value })
  }
  return Result.succeed(decoded.success)
}

const shadeFor = (pixel: MapPixel): number => {
  const index = pixel % SHADE_COUNT
  if (index === SHADE_INDEX_LOW) { return SHADE_LOW }
  if (index === SHADE_INDEX_NORMAL) { return SHADE_NORMAL }
  if (index === SHADE_INDEX_HIGH) { return SHADE_HIGH }
  return SHADE_LOWEST
}

export const mapPixelRgba = (pixel: MapPixel): MapRgba => {
  const base = MAP_BASE_COLORS[Math.floor(pixel / SHADE_COUNT)]
  if (base === null || base === undefined) { return TRANSPARENT }
  const shade = shadeFor(pixel)
  return [
    Math.floor(base[FIRST_PIXEL] * shade / BYTE_MASK),
    Math.floor(base[GREEN_INDEX] * shade / BYTE_MASK),
    Math.floor(base[BLUE_INDEX] * shade / BYTE_MASK),
    ALPHA_OPAQUE,
  ]
}
