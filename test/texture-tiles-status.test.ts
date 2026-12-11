import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { measureTextureTiles, tileCountOf, TEXTURE_TILES_THRESHOLD } from '../scripts/status/texture-tiles.js'

const measuredAt = '2026-12-11T00:00:00.000Z'

describe('content/texture-tiles', () => {
  it('passes at the threshold and fails one below it', () => {
    expect(measureTextureTiles(TEXTURE_TILES_THRESHOLD, measuredAt).verdict).toBe('pass')
    expect(measureTextureTiles(TEXTURE_TILES_THRESHOLD - 1, measuredAt).verdict).toBe('fail')
  })

  it('writes the status/v1 fields', () => {
    expect(measureTextureTiles(425, measuredAt)).toEqual({
      id: 'content/texture-tiles',
      title: 'テクスチャアトラスのタイル数',
      group: 'content',
      owner: 'mc-render',
      verdict: 'pass',
      value: 425,
      threshold: '≥140',
      unit: 'tiles',
      evidence: [],
      testRef: { file: 'test/texture-tiles-status.test.ts' },
      measuredAt,
    })
  })

  it('reads the tile count of the committed block texture manifest', () => {
    const manifest: unknown = JSON.parse(
      readFileSync(new URL('../src/assets/block-textures/manifest.json', import.meta.url), 'utf8'),
    )
    expect(tileCountOf(manifest)).toBeGreaterThan(0)
  })

  it.each([null, 'x', {}, { tileCount: '425' }, { tileCount: -1 }, { tileCount: 1.5 }])(
    'rejects a manifest without a non-negative integer tileCount: %j',
    (manifest) => {
      expect(() => tileCountOf(manifest)).toThrow(/tileCount/)
    },
  )
})
