import { describe, expect, it } from '@effect/vitest'
import {
  BlockAxis,
  BlockId,
  LocalAxis,
  blockIdOf,
  blockTypeOfId,
  encodeBlockState,
  type BlockStateFacing,
  type BlockType,
} from '@nerima-games/mc-kernel'
import { meshChunk } from '@nerima-games/mc-meshing'
import { emptyBlocks, setBlockAt } from '@nerima-games/mc-worldgen/testing'
import { Option, Result } from 'effect'

import { KERNEL_MESH_CONFIG } from '../src/application/chunk-store-mesher.js'
import { TILE_BY_BLOCK_NAME, quadTileForLookup } from '../src/domain/block-texture-map.js'
import type { FaceDirection, FaceRole } from '../src/domain/meshing-vocabulary.js'
import { chunkCoord } from './support/kernel-brands.js'

const CELL = 8
const HORIZONTAL: ReadonlyArray<BlockStateFacing> = ['north', 'east', 'south', 'west']
const ALL: ReadonlyArray<BlockStateFacing> = [...HORIZONTAL, 'up', 'down']
const DIRECTIONS: ReadonlyArray<FaceDirection> = ['zNeg', 'xPos', 'zPos', 'xNeg', 'yPos', 'yNeg']

const tileOfQuad = quadTileForLookup((blockId) => Result.getOrThrow(blockTypeOfId(blockId)))

/** Cubes the installed mesher's own registry predates; their quads come from a block of the same shape. */
const MESHED_AS: ReadonlyMap<BlockType, BlockType> = new Map<BlockType, BlockType>([
  ['blast_furnace', 'furnace'],
  ['smoker', 'furnace'],
])

const idOf = (block: BlockType): BlockId => BlockId(Option.getOrThrow(blockIdOf(block)))

/** The tile each of the six directions shows for one isolated block facing `facing`. */
const facesOf = (block: BlockType, facing: BlockStateFacing): Readonly<Record<string, ReadonlyArray<number>>> => {
  const blockId = idOf(MESHED_AS.get(block) ?? block)
  const blocks = emptyBlocks()
  setBlockAt(blocks, LocalAxis(CELL), BlockAxis(CELL), LocalAxis(CELL), blockId)
  const blockStates = new Uint32Array(blocks.length)
  blockStates[blocks.indexOf(blockId)] = Result.getOrThrow(encodeBlockState(blockId, { facing }))
  const layers = Result.getOrThrow(meshChunk(
    { blocks, blockStates, coord: chunkCoord(0, 0), height: 256 },
    {},
    KERNEL_MESH_CONFIG,
  ))
  const quads = [...layers.opaque, ...layers.transparentSolid, ...layers.specialBlocks]
    .map((quad) => ({ ...quad, blockId: idOf(block) }))
  return Object.fromEntries(DIRECTIONS.map((direction) => [
    direction,
    [...new Set(quads
      .filter((quad) => quad.direction === direction)
      .map((quad) => Result.getOrThrow(tileOfQuad(quad))))],
  ]))
}

/** Roles in `DIRECTIONS` order: north, east, south, west, up, down. */
const expected = (block: BlockType, roles: ReadonlyArray<FaceRole>): Readonly<Record<string, ReadonlyArray<number>>> =>
  Object.fromEntries(DIRECTIONS.map((direction, index) => [
    direction,
    [TILE_BY_BLOCK_NAME[block][roles[index] as FaceRole]],
  ]))

type Case = readonly [BlockType, BlockStateFacing, ReadonlyArray<FaceRole>]

const CASES: ReadonlyArray<Case> = [
  ['furnace', 'north', ['side', 'top', 'top', 'top', 'top', 'bottom']],
  ['furnace', 'east', ['top', 'side', 'top', 'top', 'top', 'bottom']],
  ['furnace', 'south', ['top', 'top', 'side', 'top', 'top', 'bottom']],
  ['furnace', 'west', ['top', 'top', 'top', 'side', 'top', 'bottom']],
  ['smoker', 'north', ['side', 'top', 'top', 'top', 'top', 'bottom']],
  ['smoker', 'east', ['top', 'side', 'top', 'top', 'top', 'bottom']],
  ['blast_furnace', 'south', ['top', 'top', 'side', 'top', 'top', 'bottom']],
  ['blast_furnace', 'west', ['top', 'top', 'top', 'side', 'top', 'bottom']],
  ['chest', 'east', ['top', 'side', 'top', 'top', 'top', 'bottom']],
  ['dispenser', 'up', ['top', 'top', 'top', 'top', 'side', 'bottom']],
  ['dropper', 'down', ['top', 'top', 'top', 'top', 'top', 'side']],
  ['observer', 'north', ['side', 'top', 'bottom', 'top', 'top', 'top']],
  ['observer', 'up', ['top', 'top', 'top', 'top', 'side', 'bottom']],
  ['piston', 'north', ['top', 'side', 'bottom', 'side', 'side', 'side']],
  ['piston', 'west', ['side', 'bottom', 'side', 'top', 'side', 'side']],
  ['sticky_piston', 'up', ['side', 'side', 'side', 'side', 'top', 'bottom']],
  ['sticky_piston', 'down', ['side', 'side', 'side', 'side', 'bottom', 'top']],
]

const ORIENTED: ReadonlyArray<readonly [BlockType, ReadonlyArray<BlockStateFacing>]> = [
  ['piston', ALL],
  ['sticky_piston', ALL],
  ['piston_head', ALL],
  ['observer', ALL],
  ['dispenser', ALL],
  ['dropper', ALL],
  ['furnace', HORIZONTAL],
  ['smoker', HORIZONTAL],
  ['blast_furnace', HORIZONTAL],
  ['chest', HORIZONTAL],
  ['ender_chest', HORIZONTAL],
]

describe('oriented block faces', () => {
  it.each(CASES)('%s facing %s shows its face images by orientation', (block, facing, roles) => {
    expect(facesOf(block, facing)).toStrictEqual(expected(block, roles))
  })

  it.each(ORIENTED)('%s looks different in every facing', (block, facings) => {
    const images = facings.map((facing) => JSON.stringify(facesOf(block, facing)))
    expect(new Set(images).size).toBe(facings.length)
  })
})
