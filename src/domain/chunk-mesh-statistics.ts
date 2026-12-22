import type { FaceDirection, LodLevel, MeshRegion } from '@nerima-games/mc-meshing'

/** How the chunk's current geometry was produced. `region` is empty when no block changed. */
export type ChunkRemesh =
  | Readonly<{ kind: 'full' }>
  | Readonly<{ kind: 'partial'; region: MeshRegion }>

export type ChunkMeshInfo = Readonly<{ lod: LodLevel; remesh: ChunkRemesh }>

/** Greedy quads, not unit faces, per ambient-occlusion level, 0 (unoccluded) to 3. */
export type AmbientOcclusionCounts = readonly [number, number, number, number]

export type ChunkQuadCounts = Readonly<{
  opaque: number
  cutout: number
  transparentSolid: number
  water: number
  fluid: number
  crossPlant: number
  blockShape: number
  specialBlock: number
}>

export type ChunkMeshStatistics = ChunkMeshInfo & Readonly<{
  quads: ChunkQuadCounts
  /** Cube faces only: opaque, cutout, transparent solid and water layers. */
  ambientOcclusion: Readonly<Record<FaceDirection, AmbientOcclusionCounts>>
}>

type ShadedFace = Readonly<{ direction: FaceDirection; ao: number }>

export type ChunkMeshStatisticsInput = Readonly<{
  info: ChunkMeshInfo
  renderLayers: Readonly<Record<'opaque' | 'cutout' | 'transparentSolid' | 'water', ReadonlyArray<object>>>
  fluids: ReadonlyArray<unknown>
  crossPlants: ReadonlyArray<unknown>
  blockShapes: ReadonlyArray<unknown>
  specialBlocks: ReadonlyArray<unknown>
}>

const NONE = 0
const ONE = 1

const isShadedFace = (quad: object): quad is ShadedFace => 'direction' in quad && 'ao' in quad

const countOcclusion = (quads: ReadonlyArray<object>): ChunkMeshStatistics['ambientOcclusion'] => {
  const counts: Record<FaceDirection, [number, number, number, number]> = {
    xNeg: [NONE, NONE, NONE, NONE],
    xPos: [NONE, NONE, NONE, NONE],
    yNeg: [NONE, NONE, NONE, NONE],
    yPos: [NONE, NONE, NONE, NONE],
    zNeg: [NONE, NONE, NONE, NONE],
    zPos: [NONE, NONE, NONE, NONE],
  }
  for (const quad of quads.filter(isShadedFace)) {
    const levels = counts[quad.direction]
    const level = levels[quad.ao]
    if (level !== undefined) {
      levels[quad.ao] = level + ONE
    }
  }
  return counts
}

export const chunkMeshStatistics = ({
  blockShapes,
  crossPlants,
  fluids,
  info,
  renderLayers,
  specialBlocks,
}: ChunkMeshStatisticsInput): ChunkMeshStatistics => ({
  ...info,
  ambientOcclusion: countOcclusion([
    ...renderLayers.opaque,
    ...renderLayers.cutout,
    ...renderLayers.transparentSolid,
    ...renderLayers.water,
  ]),
  quads: {
    blockShape: blockShapes.length,
    crossPlant: crossPlants.length,
    cutout: renderLayers.cutout.length,
    fluid: fluids.length,
    opaque: renderLayers.opaque.length,
    specialBlock: specialBlocks.length,
    transparentSolid: renderLayers.transparentSolid.length,
    water: renderLayers.water.length,
  },
})
