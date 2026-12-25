import { LOD_LEVELS, type LodLevel, type MeshLayers, simplifyMesh } from '@nerima-games/mc-meshing'
import type { MeshQuad } from './meshing-vocabulary.js'

type OpaqueQuad = MeshLayers['opaque'][number]

const [LOD_FINEST] = LOD_LEVELS

/** The corner of the first cell a quad covered when it was meshed, in chunk-local coordinates. */
export type LightOrigin = Pick<MeshQuad, 'lx' | 'lz' | 'y'>

type WithLightOrigin = { readonly lightOrigin: LightOrigin }

const withLightOrigin = (quad: OpaqueQuad): OpaqueQuad & WithLightOrigin => ({
  ...quad,
  lightOrigin: { lx: quad.lx, lz: quad.lz, y: quad.y },
})

/**
 * `simplifyMesh`, with each quad remembering its corner from before the snap.
 *
 * Snapping widens a quad outward, so its new corner can lie under higher
 * ground, where the cell across the face is solid and holds no light.
 */
export const simplifyMeshKeepingLight = (layers: MeshLayers, lod: LodLevel): MeshLayers => {
  if (lod === LOD_FINEST) {
    return layers
  }
  return simplifyMesh({ ...layers, opaque: layers.opaque.map(withLightOrigin) }, lod)
}

/** Where a quad's light is read from: its corner before simplification, if it was simplified. */
export const lightOriginOf = (quad: MeshQuad & Partial<WithLightOrigin>): LightOrigin => quad.lightOrigin ?? quad
