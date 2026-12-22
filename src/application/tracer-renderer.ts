import {
  type PresentationBufferGeometry,
  type PresentationMaterial,
  type PresentationObject3D,
  type RenderPresentationSurface,
  makePresentationColor,
  makePresentationItemSize,
} from './render-presentation-surface.js'
import type { RenderPresentationTexture } from './render-presentation-assets.js'
import type { PresentationBasicMaterial } from './render-presentation-surface.js'
import type { Tracer, TracerId } from '../domain/hit-feedback.js'

export type TracerRenderer = Readonly<{
  sceneObject: PresentationObject3D
  /** Show exactly these tracers. Ids absent from the list are released. */
  update: (tracers: ReadonlyArray<Tracer>) => void
  dispose: () => void
}>

const TRACER_COLOR = 0xfff2ce
const POSITION_COMPONENT_COUNT = 3

/** Draw projectile tracers as world-space line segments. Attach `sceneObject` to the scene. */
export const createTracerRenderer = <
  TTexture extends RenderPresentationTexture,
  TGeometry extends PresentationBufferGeometry,
  TBasicMaterial extends PresentationBasicMaterial<TTexture>,
  TLineMaterial extends PresentationMaterial,
  TPointsMaterial extends PresentationMaterial,
>(
  surface: RenderPresentationSurface<TTexture, TGeometry, TBasicMaterial, TLineMaterial, TPointsMaterial>,
): TracerRenderer => {
  const sceneObject = new surface.Group()
  const material = new surface.LineBasicMaterial({ color: makePresentationColor(TRACER_COLOR) })
  const lines = new Map<TracerId, { readonly geometry: TGeometry; readonly object: PresentationObject3D }>()

  const add = ({ from, id, to }: Tracer): void => {
    const geometry = new surface.BufferGeometry()
    geometry.setAttribute('position', new surface.BufferAttribute(
      new Float32Array([from.x, from.y, from.z, to.x, to.y, to.z]),
      makePresentationItemSize(POSITION_COMPONENT_COUNT),
    ))
    geometry.computeBoundingSphere()
    const object = new surface.LineSegments(geometry, material)
    sceneObject.add(object)
    lines.set(id, { geometry, object })
  }

  const release = (keep: ReadonlySet<TracerId>): void => {
    for (const [id, line] of lines) {
      if (!keep.has(id)) {
        sceneObject.remove(line.object)
        line.geometry.dispose()
        lines.delete(id)
      }
    }
  }

  return {
    dispose: () => {
      release(new Set())
      material.dispose()
    },
    sceneObject,
    update: (tracers) => {
      release(new Set(tracers.map(({ id }) => id)))
      for (const tracer of tracers) {
        if (!lines.has(tracer.id)) {
          add(tracer)
        }
      }
    },
  }
}
