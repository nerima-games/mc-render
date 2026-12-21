import { describe, expect, it } from '@effect/vitest'
import { Result } from 'effect'
import { HELD_TOOL_SIDE, heldToolPixels, spyglassPresentation } from '../src/domain/held-tool-view'

describe('held tool presentation', () => {
  it('tracks map pixels, position, compass and clock values', () => {
    const pixels = Array.from({ length: HELD_TOOL_SIDE ** 2 }, () => null as number | null)
    const map = { center: { x: 0, z: 0 }, dimension: 'overworld', pixels, scale: 0 }
    const player = { x: 0, z: 0 }
    const first = Result.getOrThrow(heldToolPixels({ kind: 'map', map, player, playerDimension: 'overworld' }, 0))
    pixels[0] = 6
    const second = Result.getOrThrow(heldToolPixels({ kind: 'map', map, player, playerDimension: 'overworld' }, 0))
    expect(first.slice(0, 4)).toEqual(new Uint8Array([0, 0, 0, 0]))
    expect(second.slice(0, 4)).toEqual(new Uint8Array([127, 178, 56, 255]))
    expect(Result.getOrThrow(heldToolPixels({ kind: 'map', map, player: { x: 10, z: 0 }, playerDimension: 'overworld' }, 0))).not.toEqual(second)
    expect(heldToolPixels({ kind: 'compass', compass: { kind: 'target', bearingRadians: 0 } }, 0))
      .not.toEqual(heldToolPixels({ kind: 'compass', compass: { kind: 'target', bearingRadians: 1 } }, 0))
    expect(heldToolPixels({ kind: 'clock', clock: { kind: 'time', dayFraction: 0 } }, 0))
      .not.toEqual(heldToolPixels({ kind: 'clock', clock: { kind: 'time', dayFraction: 0.25 } }, 0))
    expect(heldToolPixels({ kind: 'clock', clock: { kind: 'spinning' } }, 0))
      .not.toEqual(heldToolPixels({ kind: 'clock', clock: { kind: 'spinning' } }, 1))
  })

  it('clears missing data and reports invalid pixels', () => {
    expect(Result.getOrThrow(heldToolPixels({ kind: 'none' }, 0)).every((value) => value === 0)).toBe(true)
    const pixels = Array.from({ length: HELD_TOOL_SIDE ** 2 }, () => null as number | null)
    pixels[0] = 256
    expect(Result.isFailure(heldToolPixels({ kind: 'map', map: { center: { x: 0, z: 0 }, pixels, scale: 0 }, player: { x: 0, z: 0 } }, 0))).toBe(true)
  })

  it('rejects incomplete maps and invalid clock or animation values', () => {
    const map = { center: { x: 0, z: 0 }, pixels: [], scale: 0 }
    expect(Result.isFailure(heldToolPixels({ kind: 'map', map, player: { x: 0, z: 0 } }, 0))).toBe(true)
    expect(Result.isFailure(heldToolPixels({ kind: 'clock', clock: { kind: 'time', dayFraction: 2 } }, 0))).toBe(true)
    expect(Result.isFailure(heldToolPixels({ kind: 'none' }, Number.NaN))).toBe(true)
    expect(Result.isSuccess(heldToolPixels({ kind: 'compass', compass: { kind: 'spinning' } }, 1))).toBe(true)
    expect(Result.isFailure(heldToolPixels(null, 0))).toBe(true)
    expect(Result.isFailure(heldToolPixels({ kind: 'compass', compass: { kind: 'target', bearingRadians: Infinity } }, 0))).toBe(true)
    expect(Result.isFailure(heldToolPixels({ kind: 'map', map: { ...map, dimension: 5 }, player: { x: 0, z: 0 } }, 0))).toBe(true)
    expect(Result.isFailure(heldToolPixels({ kind: 'map', map: { ...map, scale: 5 }, player: { x: 0, z: 0 } }, 0))).toBe(true)
  })

  it('does not draw an off-map player marker', () => {
    const pixels = Array.from({ length: HELD_TOOL_SIDE ** 2 }, () => null)
    const view = { kind: 'map' as const, map: { center: { x: 0, z: 0 }, dimension: 'overworld', pixels, scale: 0 }, player: { x: 1000, z: 1000 }, playerDimension: 'overworld' }
    expect(Result.getOrThrow(heldToolPixels(view, 0)).every((value) => value === 0)).toBe(true)
  })

  it('does not place a player marker when the dimension is missing or different', () => {
    const pixels = Array.from({ length: HELD_TOOL_SIDE ** 2 }, () => null)
    const view = { kind: 'map' as const, map: { center: { x: 0, z: 0 }, dimension: 'overworld', pixels, scale: 0 }, player: { x: 0, z: 0 } }
    expect(Result.getOrThrow(heldToolPixels(view, 0)).every((value) => value === 0)).toBe(true)
    expect(Result.getOrThrow(heldToolPixels({ ...view, playerDimension: 'nether' }, 0)).every((value) => value === 0)).toBe(true)
    for (const dimension of ['', 'Overworld!!', 'the_nether']) {
      expect(Result.isFailure(heldToolPixels({ ...view, playerDimension: dimension }, 0))).toBe(true)
      expect(Result.isFailure(heldToolPixels({ ...view, map: { ...view.map, dimension } }, 0))).toBe(true)
    }
  })

  it('restores the neutral spyglass settings', () => {
    expect(Result.getOrThrow(spyglassPresentation(true))).toEqual({ fovScale: 0.1, sensitivityScale: 0.1, vignette: true })
    expect(Result.getOrThrow(spyglassPresentation(false))).toEqual({ fovScale: 1, sensitivityScale: 1, vignette: false })
    expect(Result.isFailure(spyglassPresentation(null))).toBe(true)
  })
})
