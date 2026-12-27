import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { BlockAxis, BlockId, LocalAxis, blockIdOf, blockTypeOfId, type BlockType } from '@nerima-games/mc-kernel'
import { meshChunk } from '@nerima-games/mc-meshing'
import { emptyBlocks, setBlockAt } from '@nerima-games/mc-worldgen/testing'
import { Option, Result } from 'effect'

import { ATLAS_LAYOUT, atlasTileOrigin, loadAndGenerateBlockTextures } from '../scripts/generate-block-textures'
import { KERNEL_MESH_CONFIG } from '../src/application/chunk-store-mesher'
import { quadTileForLookup } from '../src/domain/block-texture-map'
import { buildBlockShapeGeometry } from '../src/domain/chunk-geometry'
import { chunkCoord } from './support/kernel-brands'

const BLOCKS: ReadonlyArray<BlockType> = ['end_rod', 'redstone_torch', 'redstone_wall_torch', 'redstone_wire']
const CELL = 8
const CHANNELS = 4
const ALPHA = 3
const OPAQUE_ALPHA = 255
const UV_COMPONENTS = 2

describe('special face atlas visibility', () => {
  it('maps every generated face of rods, torches and wire to an opaque atlas pixel', async () => {
    const generated = await loadAndGenerateBlockTextures()
    if (generated._tag === 'Failure') {
      throw new Error(generated.error.message)
    }
    expect(generated.value.png).toStrictEqual(await readFile(new URL('../src/assets/block-textures/atlas.png', import.meta.url)))
    const tileFor = quadTileForLookup((id) => Result.getOrThrow(blockTypeOfId(id)))

    for (const block of BLOCKS) {
      const blocks = emptyBlocks()
      const id = BlockId(Option.getOrThrow(blockIdOf(block)))
      setBlockAt(blocks, LocalAxis(CELL), BlockAxis(CELL), LocalAxis(CELL), id)
      const mesh = Result.getOrThrow(meshChunk({ blocks, coord: chunkCoord(0, 0), height: 256 }, {}, KERNEL_MESH_CONFIG))
      expect(mesh.specialBlocks.length, block).toBeGreaterThan(0)
      for (const [faceIndex, quad] of mesh.specialBlocks.entries()) {
        const geometry = buildBlockShapeGeometry([quad], 0, 0, undefined, (face) => Result.getOrThrow(tileFor(face)))
        const tile = Result.getOrThrow(tileFor(quad))
        expect(Array.from(geometry.tileIndices)).toEqual([tile, tile, tile, tile])
        const origin = atlasTileOrigin(tile)
        if (origin._tag === 'Failure') {
          throw new Error(origin.error.message)
        }
        const us = Array.from(geometry.uvs).filter((_, index) => index % UV_COMPONENTS === 0)
        const vs = Array.from(geometry.uvs).filter((_, index) => index % UV_COMPONENTS !== 0)
        let visible = false
        for (let y = 0; y < ATLAS_LAYOUT.tilePixels; y += 1) {
          for (let x = 0; x < ATLAS_LAYOUT.tilePixels; x += 1) {
            const u = (x + 0.5) / ATLAS_LAYOUT.tilePixels
            const v = 1 - (y + 0.5) / ATLAS_LAYOUT.tilePixels
            const inside = u >= Math.min(...us) && u <= Math.max(...us) && v >= Math.min(...vs) && v <= Math.max(...vs)
            const px = origin.value.x + ATLAS_LAYOUT.gutterPixels + x
            const py = origin.value.y + ATLAS_LAYOUT.gutterPixels + y
            const alpha = generated.value.rgba[(py * ATLAS_LAYOUT.width + px) * CHANNELS + ALPHA]
            if (inside && alpha === OPAQUE_ALPHA) {
              visible = true
            }
          }
        }
        expect(visible, `${block} face ${faceIndex} ${quad.direction}`).toBe(true)
      }
    }
  })
})
