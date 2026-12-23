import type { FaceDirection, LodLevel, MeshRegion } from '@nerima-games/mc-meshing'
import { Brand } from 'effect'

/** How the chunk's current geometry was produced. `region` is empty when no block changed. */
export type ChunkRemesh =
  | Readonly<{ kind: 'full' }>
  | Readonly<{ kind: 'partial'; region: MeshRegion }>

export type ChunkMeshInfo = Readonly<{ lod: LodLevel; remesh: ChunkRemesh }>

export type QuadCount = Brand.Branded<number, 'QuadCount'>
const quadCount = Brand.nominal<QuadCount>()

/** Greedy quads, not unit faces, per ambient-occlusion level, 0 (unoccluded) to 3. */
export type AmbientOcclusionCounts = readonly [QuadCount, QuadCount, QuadCount, QuadCount]

export type ChunkQuadCounts = Readonly<{
  opaque: QuadCount
  cutout: QuadCount
  transparentSolid: QuadCount
  /** The water cube layer and water fluid quads. */
  water: QuadCount
  /** Fluid quads other than water. */
  fluid: QuadCount
  crossPlant: QuadCount
  blockShape: QuadCount
  specialBlock: QuadCount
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
  fluids: Readonly<{ water: ReadonlyArray<unknown>; transparent: ReadonlyArray<unknown> }>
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
  const branded = ([none, low, medium, high]: [number, number, number, number]): AmbientOcclusionCounts =>
    [quadCount(none), quadCount(low), quadCount(medium), quadCount(high)]
  return {
    xNeg: branded(counts.xNeg),
    xPos: branded(counts.xPos),
    yNeg: branded(counts.yNeg),
    yPos: branded(counts.yPos),
    zNeg: branded(counts.zNeg),
    zPos: branded(counts.zPos),
  }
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
    blockShape: quadCount(blockShapes.length),
    crossPlant: quadCount(crossPlants.length),
    cutout: quadCount(renderLayers.cutout.length),
    fluid: quadCount(fluids.transparent.length),
    opaque: quadCount(renderLayers.opaque.length),
    specialBlock: quadCount(specialBlocks.length),
    transparentSolid: quadCount(renderLayers.transparentSolid.length),
    water: quadCount(renderLayers.water.length + fluids.water.length),
  },
})
