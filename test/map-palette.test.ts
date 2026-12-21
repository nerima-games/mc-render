import { describe, expect, it } from '@effect/vitest'
import { Result, Schema } from 'effect'
import { MAP_BASE_COLORS, MAP_SHADE_MULTIPLIERS, MapPixelErrorSchema, MapPixelSchema, MapRgbaSchema, mapPixel, mapPixelRgba } from '../src/domain/map-palette'

describe('map palette', () => {
  it('decodes the documented colors and all four shades', () => {
    expect(MAP_BASE_COLORS).toHaveLength(62)
    expect(MAP_SHADE_MULTIPLIERS).toEqual([180, 220, 255, 135])
    expect([0, 1, 2, 3].map((pixel) => mapPixelRgba(Result.getOrThrow(mapPixel(pixel)))))
      .toEqual([[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]])
    expect([4, 5, 6, 7].map((pixel) => mapPixelRgba(Result.getOrThrow(mapPixel(pixel)))))
      .toEqual([[89, 125, 39, 255], [109, 153, 48, 255], [127, 178, 56, 255], [67, 94, 29, 255]])
    expect(mapPixelRgba(Result.getOrThrow(mapPixel(50)))).toEqual([64, 64, 255, 255])
    expect(mapPixelRgba(Result.getOrThrow(mapPixel(246)))).toEqual([127, 167, 150, 255])
  })

  it('rejects values outside the documented palette and non-integers', () => {
    for (const value of [-1, 248, 255, 256, 1.5, NaN, Infinity, '4']) {
      expect(Result.isFailure(mapPixel(value))).toBe(true)
    }
  })

  it('exposes codecs for palette values, color channels, and errors', () => {
    expect(Result.isSuccess(Schema.decodeUnknownResult(MapPixelSchema)(247))).toBe(true)
    expect(Result.isFailure(Schema.decodeUnknownResult(MapPixelSchema)(248))).toBe(true)
    expect(Result.isSuccess(Schema.decodeUnknownResult(MapRgbaSchema)([0, 1, 2, 255]))).toBe(true)
    expect(Result.isFailure(Schema.decodeUnknownResult(MapRgbaSchema)([0, 1, 2, 256]))).toBe(true)
    expect(Result.isSuccess(Schema.decodeUnknownResult(MapPixelErrorSchema)({ kind: 'invalid-map-pixel', value: 248 }))).toBe(true)
  })
})
