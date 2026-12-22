import { describe, expect, it } from '@effect/vitest'
import { DeltaTimeSecs } from '@nerima-games/mc-kernel'
import * as THREE from 'three'
import { createTracerRenderer } from '../src/application/tracer-renderer.js'
import { TracerId, type Tracer } from '../src/domain/hit-feedback.js'

const surface = {
  ...THREE,
  BufferGeometry: class extends THREE.BufferGeometry<THREE.NormalBufferAttributes> {},
}
const tracer = (id: number): Tracer => ({
  from: { dimension: 'overworld', x: id, y: 2, z: 3 } as Tracer['from'],
  id: TracerId(id),
  remainingSecs: DeltaTimeSecs(0.1),
  to: { dimension: 'overworld', x: id + 1, y: 2, z: 3 } as Tracer['to'],
})
const segments = (object: unknown): ReadonlyArray<THREE.LineSegments> => {
  if (!(object instanceof THREE.Group)) {
    throw new Error('expected the tracer group')
  }
  return object.children.filter((child) => child instanceof THREE.LineSegments)
}

describe('createTracerRenderer', () => {
  it('draws one line per live tracer and releases the ones that disappear', () => {
    const renderer = createTracerRenderer(surface)
    renderer.update([tracer(1), tracer(2)])
    const [first, second] = segments(renderer.sceneObject)
    expect([...(first?.geometry.getAttribute('position').array ?? [])]).toStrictEqual([1, 2, 3, 2, 2, 3])
    let disposed = 0
    first?.geometry.addEventListener('dispose', () => { disposed += 1 })

    renderer.update([tracer(2)])
    expect(segments(renderer.sceneObject)).toStrictEqual([second])
    expect(disposed).toBe(1)

    renderer.dispose()
    expect(segments(renderer.sceneObject)).toStrictEqual([])
  })
})
