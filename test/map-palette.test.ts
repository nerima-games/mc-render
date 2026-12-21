import { describe, expect, it } from '@effect/vitest'
import { Result } from 'effect'
import { MAP_BASE_COLORS, MAP_SHADE_MULTIPLIERS, mapPixel, mapPixelRgba } from '../src/domain/map-palette'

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
})
