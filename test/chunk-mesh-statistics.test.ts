import { describe, expect, it } from '@effect/vitest'
import { chunkMeshStatistics } from '../src/domain/chunk-mesh-statistics.js'

describe('chunkMeshStatistics', () => {
  it('counts quads per layer and cube faces per occlusion level', () => {
    const statistics = chunkMeshStatistics({
      blockShapes: [{}],
      crossPlants: [{}, {}],
      fluids: { transparent: [{}], water: [{}, {}] },
      info: { lod: 0, remesh: { kind: 'full' } },
      renderLayers: {
        cutout: [{ ao: 1, direction: 'xPos' }],
        opaque: [{ ao: 0, direction: 'yPos' }, { ao: 0, direction: 'yPos' }, { ao: 3, direction: 'yPos' }],
        transparentSolid: [{ ao: 2, direction: 'zNeg' }, {}],
        water: [{ ao: 9, direction: 'yNeg' }],
      },
      specialBlocks: [],
    })

    expect(statistics.quads).toStrictEqual({
      blockShape: 1, crossPlant: 2, cutout: 1, fluid: 1, opaque: 3, specialBlock: 0, transparentSolid: 2, water: 3,
    })
    expect(statistics.ambientOcclusion).toStrictEqual({
      xNeg: [0, 0, 0, 0],
      xPos: [0, 1, 0, 0],
      yNeg: [0, 0, 0, 0],
      yPos: [2, 0, 0, 1],
      zNeg: [0, 0, 1, 0],
      zPos: [0, 0, 0, 0],
    })
    expect(statistics.lod).toBe(0)
  })
})
