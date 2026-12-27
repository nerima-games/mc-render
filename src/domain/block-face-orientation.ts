import type { BlockStateFacing, BlockType } from '@nerima-games/mc-kernel'

import type { FaceDirection, FaceRole, GeometryQuad } from './meshing-vocabulary.js'
import type { BlockNameLookup } from './block-texture-map.js'

const DIRECTION_BY_FACING: Readonly<Record<BlockStateFacing, FaceDirection>> = {
  down: 'yNeg',
  east: 'xPos',
  north: 'zNeg',
  south: 'zPos',
  up: 'yPos',
  west: 'xNeg',
}

const OPPOSITE_DIRECTION: Readonly<Record<FaceDirection, FaceDirection>> = {
  xNeg: 'xPos',
  xPos: 'xNeg',
  yNeg: 'yPos',
  yPos: 'yNeg',
  zNeg: 'zPos',
  zPos: 'zNeg',
}

/** Which of a block's three images one face shows, given the direction its front points. */
type FaceLayout = (direction: FaceDirection, front: FaceDirection, role: FaceRole) => FaceRole

/** Front image in the `top` tile, back image in `bottom`, casing in `side`. */
const frontOnTopTile: FaceLayout = (direction, front) => {
  if (direction === front) {
    return 'top'
  }
  if (direction === OPPOSITE_DIRECTION[front]) {
    return 'bottom'
  }
  return 'side'
}

/** Front image in the `side` tile; the other horizontal faces take the plain `top` casing. */
const frontOnSideTile: FaceLayout = (direction, front, role) => {
  if (direction === front) {
    return 'side'
  }
  if (role === 'side') {
    return 'top'
  }
  return role
}

/** Front image in the `side` tile, back image in `bottom`, casing in `top`. */
const observerLayout: FaceLayout = (direction, front) => {
  if (direction === front) {
    return 'side'
  }
  if (direction === OPPOSITE_DIRECTION[front]) {
    return 'bottom'
  }
  return 'top'
}

const LAYOUT_BY_BLOCK: ReadonlyMap<unknown, FaceLayout> = new Map<BlockType, FaceLayout>([
  ['blast_furnace', frontOnSideTile],
  ['chest', frontOnSideTile],
  ['dispenser', frontOnSideTile],
  ['dropper', frontOnSideTile],
  ['ender_chest', frontOnSideTile],
  ['furnace', frontOnSideTile],
  ['observer', observerLayout],
  ['piston', frontOnTopTile],
  ['piston_head', frontOnTopTile],
  ['smoker', frontOnSideTile],
  ['sticky_piston', frontOnTopTile],
])

/** The image role of a quad's face once the block's `facing` state is applied. */
export const orientedFaceRole = (blockNameOf: BlockNameLookup, quad: GeometryQuad): FaceRole => {
  if ('textureRole' in quad && quad.textureRole !== undefined) {
    return quad.textureRole
  }
  if (!('direction' in quad) || !('blockState' in quad) || quad.blockState?.facing === undefined) {
    return quad.role
  }
  const layout = LAYOUT_BY_BLOCK.get(blockNameOf(quad.blockId))
  if (layout === undefined) {
    return quad.role
  }
  return layout(quad.direction, DIRECTION_BY_FACING[quad.blockState.facing], quad.role)
}
