import { describe, expect, it } from '@effect/vitest'
import { BLOCK_TYPES } from '@nerima-games/mc-kernel'
import { Result } from 'effect'
import blockTextureManifest from '../src/assets/block-textures/manifest.json' with { type: 'json' }
import { TILE_BY_BLOCK_NAME, referencedTileIndices, tileIndexForBlockName } from '../src/domain/block-texture-map.js'
import { TEXTURE_TILES_THRESHOLD } from '../scripts/status/texture-tiles.js'

const FACE_ROLES = ['top', 'side', 'bottom'] as const

describe('texture atlas parity', () => {
  it('commits at least the required number of tiles', () => {
    expect(blockTextureManifest.tileCount).toBeGreaterThanOrEqual(TEXTURE_TILES_THRESHOLD)
    expect(referencedTileIndices().length).toBeGreaterThanOrEqual(TEXTURE_TILES_THRESHOLD)
  })

  it('maps every face of every kernel block to a tile inside the atlas', () => {
    expect(Object.keys(TILE_BY_BLOCK_NAME).toSorted()).toStrictEqual([...BLOCK_TYPES].toSorted())
    for (const blockName of BLOCK_TYPES) {
      for (const role of FACE_ROLES) {
        const declared = TILE_BY_BLOCK_NAME[blockName][role]
        const looked = Result.match(tileIndexForBlockName(blockName, role), {
          onFailure: ({ reason }) => reason,
          onSuccess: (tile) => tile,
        })
        expect(declared, `${blockName}.${role}`).toBeLessThan(blockTextureManifest.tileCount)
        // A staged plant has no tile until the caller names its growth stage.
        expect([declared, 'missing-texture-stage'], `${blockName}.${role}`).toContain(looked)
      }
    }
    expect(Math.max(...referencedTileIndices())).toBeLessThan(blockTextureManifest.tileCount)
  })
})
