import { describe, expect, it } from '@effect/vitest'
import { Result } from 'effect'
import * as THREE from 'three'
import { createHeldToolRenderer } from '../src/application/held-tool-renderer'

const surface = { ...THREE, BufferGeometry: class extends THREE.BufferGeometry<THREE.NormalBufferAttributes> {} }
const frame = { aspect: 1, effectiveFov: 75, spinRadians: 0 }

const inside = (vertices: Float32Array, x: number, y: number): boolean => {
  for (let i = 0; i < vertices.length; i += 9) {
    const ax = vertices[i] ?? 0; const ay = vertices[i + 1] ?? 0
    const bx = vertices[i + 3] ?? 0; const by = vertices[i + 4] ?? 0
    const cx = vertices[i + 6] ?? 0; const cy = vertices[i + 7] ?? 0
    const a = (bx - ax) * (y - ay) - (by - ay) * (x - ax)
    const b = (cx - bx) * (y - by) - (cy - by) * (x - bx)
    const c = (ax - cx) * (y - cy) - (ay - cy) * (x - cx)
    if ((a >= 0 && b >= 0 && c >= 0) || (a <= 0 && b <= 0 && c <= 0)) { return true }
  }
  return false
}

const normalsMatchTriangles = (positions: ArrayLike<number>, normals: ArrayLike<number>): boolean => {
  if (positions.length !== normals.length || positions.length % 9 !== 0) { return false }
  for (let offset = 0; offset < positions.length; offset += 9) {
    const abx = (positions[offset + 3] ?? 0) - (positions[offset] ?? 0)
    const aby = (positions[offset + 4] ?? 0) - (positions[offset + 1] ?? 0)
    const abz = (positions[offset + 5] ?? 0) - (positions[offset + 2] ?? 0)
    const acx = (positions[offset + 6] ?? 0) - (positions[offset] ?? 0)
    const acy = (positions[offset + 7] ?? 0) - (positions[offset + 1] ?? 0)
    const acz = (positions[offset + 8] ?? 0) - (positions[offset + 2] ?? 0)
    const nx = aby * acz - abz * acy
    const ny = abz * acx - abx * acz
    const nz = abx * acy - aby * acx
    const magnitude = Math.hypot(nx, ny, nz)
    if (magnitude === 0) { return false }
    for (let vertex = 0; vertex < 3; vertex += 1) {
      const normalOffset = offset + vertex * 3
      const dot = nx * (normals[normalOffset] ?? 0) + ny * (normals[normalOffset + 1] ?? 0) + nz * (normals[normalOffset + 2] ?? 0)
      if (Math.abs(dot / magnitude - 1) > 1e-6) { return false }
    }
  }
  return true
}

describe('held tool renderer', () => {
  it('provides a face normal for every held item and aperture mask triangle', () => {
    const renderer = createHeldToolRenderer(surface)
    expect(Result.isSuccess(renderer.update({ ...frame, aspect: 16 / 9, view: { kind: 'spyglass', active: true } }))).toBe(true)
    const group = renderer.object as THREE.Group
    for (const child of group.children) {
      const geometry = (child as THREE.Mesh<THREE.BufferGeometry>).geometry
      const position = geometry.getAttribute('position')
      const normal = geometry.getAttribute('normal')
      expect(normal?.itemSize).toBe(3)
      expect(normalsMatchTriangles(position.array, normal?.array ?? new Float32Array())).toBe(true)
    }
    renderer.dispose()
  })

  it('covers every sampled point outside the aperture at landscape and portrait aspect ratios', () => {
    for (const aspect of [1, 4 / 3, 16 / 9, 21 / 9, 844 / 390, 390 / 844]) {
      const renderer = createHeldToolRenderer(surface)
      expect(Result.isSuccess(renderer.update({ ...frame, aspect, view: { kind: 'spyglass', active: true } }))).toBe(true)
      const group = renderer.object as THREE.Group
      const mask = group.children[1] as THREE.Mesh<THREE.BufferGeometry>
      const vertices = mask.geometry.getAttribute('position').array as Float32Array
      const height = Math.tan(75 * Math.PI / 360) * 0.2
      const width = height * aspect
      const radius = Math.min(width, height) * 0.82
      let uncovered = 0
      for (let row = 0; row < 160; row += 1) {
        for (let column = 0; column < 160; column += 1) {
          const x = ((column + 0.5) / 160 * 2 - 1) * width
          const y = ((row + 0.5) / 160 * 2 - 1) * height
          if (Math.hypot(x, y) >= radius && !inside(vertices, x, y)) { uncovered += 1 }
        }
      }
      expect(uncovered).toBe(0)
      renderer.dispose()
    }
  })

  it('keeps the same position attributes while the field of view and aspect are unchanged', () => {
    const renderer = createHeldToolRenderer(surface)
    const group = renderer.object as THREE.Group
    const item = group.children[0] as THREE.Mesh<THREE.BufferGeometry>
    const mask = group.children[1] as THREE.Mesh<THREE.BufferGeometry>
    const view = { kind: 'spyglass' as const, active: true }
    expect(Result.isSuccess(renderer.update({ ...frame, view }))).toBe(true)
    const itemPosition = item.geometry.getAttribute('position') as THREE.BufferAttribute
    const maskPosition = mask.geometry.getAttribute('position') as THREE.BufferAttribute
    const itemVersion = itemPosition.version
    const maskVersion = maskPosition.version
    for (let repeat = 0; repeat < 3; repeat += 1) {
      expect(Result.isSuccess(renderer.update({ ...frame, view }))).toBe(true)
    }
    expect(item.geometry.getAttribute('position')).toBe(itemPosition)
    expect(mask.geometry.getAttribute('position')).toBe(maskPosition)
    expect(itemPosition.version).toBe(itemVersion)
    expect(maskPosition.version).toBe(maskVersion)
    renderer.dispose()
  })

  it('rewrites the same position attributes when the aspect changes', () => {
    const renderer = createHeldToolRenderer(surface)
    const group = renderer.object as THREE.Group
    const item = group.children[0] as THREE.Mesh<THREE.BufferGeometry>
    const mask = group.children[1] as THREE.Mesh<THREE.BufferGeometry>
    const view = { kind: 'spyglass' as const, active: true }
    expect(Result.isSuccess(renderer.update({ ...frame, aspect: 1, view }))).toBe(true)
    const itemPosition = item.geometry.getAttribute('position') as THREE.BufferAttribute
    const maskPosition = mask.geometry.getAttribute('position') as THREE.BufferAttribute
    const itemBefore = Array.from(itemPosition.array)
    const maskBefore = Array.from(maskPosition.array)
    const itemVersion = itemPosition.version
    const maskVersion = maskPosition.version
    expect(Result.isSuccess(renderer.update({ ...frame, aspect: 16 / 9, view }))).toBe(true)
    expect(item.geometry.getAttribute('position')).toBe(itemPosition)
    expect(mask.geometry.getAttribute('position')).toBe(maskPosition)
    expect(itemPosition.array).not.toEqual(itemBefore)
    expect(maskPosition.array).not.toEqual(maskBefore)
    expect(itemPosition.version).toBeGreaterThan(itemVersion)
    expect(maskPosition.version).toBeGreaterThan(maskVersion)
    const height = Math.tan(75 * Math.PI / 360) * 0.2
    const rightEdge = Math.max(...Array.from(itemPosition.array).filter((_value, index) => index % 3 === 0))
    expect(rightEdge).toBeCloseTo(height * 16 / 9 * 0.92, 6)
    renderer.dispose()
  })

  it('reuses unchanged map pixels and detects mutations, invalid input, and tool changes', () => {
    const renderer = createHeldToolRenderer(surface)
    const pixels: Array<number | null> = Array.from({ length: 128 * 128 }, () => null)
    const view = { kind: 'map' as const, map: { center: { x: 0, z: 0 }, dimension: 'overworld' as const, pixels, scale: 0 }, player: { x: 0, z: 0 }, playerDimension: 'overworld' as const }
    const group = renderer.object as THREE.Group
    const item = group.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>
    const texture = item.material.map as THREE.DataTexture
    expect(Result.isSuccess(renderer.update({ ...frame, view }))).toBe(true)
    const { version } = texture
    expect(Result.isSuccess(renderer.update({ ...frame, view }))).toBe(true)
    expect(texture.version).toBe(version)
    expect(Result.isFailure(Reflect.apply(renderer.update, undefined, [{ ...frame, view: { ...view, map: { ...view.map, pixels: null } } }]))).toBe(true)
    expect(Result.isSuccess(renderer.update({ ...frame, view }))).toBe(true)
    expect(Result.isFailure(renderer.update({ ...frame, view: { ...view, map: { ...view.map, pixels: [] } } }))).toBe(true)
    expect(Result.isSuccess(renderer.update({ ...frame, view }))).toBe(true)
    pixels[0] = 6
    expect(Result.isSuccess(renderer.update({ ...frame, view }))).toBe(true)
    expect(texture.version).toBe(version + 3)
    pixels[0] = 248
    expect(Result.isFailure(renderer.update({ ...frame, view }))).toBe(true)
    pixels[0] = 6
    expect(Result.isSuccess(renderer.update({ ...frame, view }))).toBe(true)
    expect(Result.isFailure(renderer.update({ ...frame, spinRadians: NaN, view }))).toBe(true)
    expect(Result.isSuccess(renderer.update({ ...frame, view: { kind: 'none' } }))).toBe(true)
    expect(Result.isSuccess(renderer.update({ ...frame, view }))).toBe(true)
    renderer.dispose()
  })
})
