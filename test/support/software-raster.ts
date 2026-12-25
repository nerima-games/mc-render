/**
 * Counts the pixels a triangle list leaves open.
 *
 * It follows the GL rules that decide whether a seam shows: float32 transforms,
 * window coordinates snapped to a subpixel grid, and a fill rule that gives a
 * shared edge to exactly one triangle. Four subpixel bits is the least WebGL
 * permits; eight is what desktop GPUs have.
 */
type Point = readonly [x: number, y: number]
export type Camera = {
  readonly eye: readonly [number, number, number]
  readonly pitch: number
  readonly yaw: number
}
export type Triangle = readonly [Corner, Corner, Corner]
export type Corner = readonly [x: number, y: number, z: number]

const PICTURE = 256
const FOCAL = Math.fround(1 / Math.tan((37.5 * Math.PI) / 180))

const projectorOf = ({ eye, pitch, yaw }: Camera, subpixelBits: number) => {
  const [cosYaw, sinYaw, cosPitch, sinPitch] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)]
  const rowOf = (a: number, b: number, c: number) => {
    const [x, y, z] = [Math.fround(a), Math.fround(b), Math.fround(c)]
    const translation = Math.fround(-(a * eye[0] + b * eye[1] + c * eye[2]))
    return (px: number, py: number, pz: number): number =>
      Math.fround(Math.fround(Math.fround(Math.fround(x * px) + Math.fround(y * py)) + Math.fround(z * pz)) + translation)
  }
  const right = rowOf(cosYaw, 0, -sinYaw)
  const up = rowOf(sinYaw * sinPitch, cosPitch, cosYaw * sinPitch)
  const back = rowOf(sinYaw * cosPitch, -sinPitch, cosYaw * cosPitch)
  const half = (PICTURE * 2 ** subpixelBits) / 2
  return ([x, y, z]: Corner): Point => {
    const w = -back(x, y, z)
    return [
      Math.round((Math.fround(FOCAL * right(x, y, z)) / w + 1) * half),
      Math.round((Math.fround(FOCAL * up(x, y, z)) / w + 1) * half),
    ]
  }
}

const edge = (from: Point, to: Point, x: number, y: number): number =>
  (to[0] - from[0]) * (y - from[1]) - (to[1] - from[1]) * (x - from[0])

const ownsEdge = (from: Point, to: Point): boolean =>
  to[1] > from[1] || (to[1] === from[1] && to[0] > from[0])

const fillTriangle = (covered: Uint8Array, a: Point, b: Point, c: Point, subpixelBits: number): void => {
  if (edge(a, b, c[0], c[1]) <= 0) {
    return
  }
  const unit = 2 ** subpixelBits
  const first = (low: number): number => Math.max(0, Math.floor(low / unit) - 1)
  const last = (high: number): number => Math.min(PICTURE - 1, Math.ceil(high / unit))
  const [ownsAb, ownsBc, ownsCa] = [ownsEdge(a, b), ownsEdge(b, c), ownsEdge(c, a)]
  const [lastRow, lastColumn] = [last(Math.max(a[1], b[1], c[1])), last(Math.max(a[0], b[0], c[0]))]
  for (let row = first(Math.min(a[1], b[1], c[1])); row <= lastRow; row += 1) {
    const y = (row + 0.5) * unit
    for (let column = first(Math.min(a[0], b[0], c[0])); column <= lastColumn; column += 1) {
      const x = (column + 0.5) * unit
      const ab = edge(a, b, x, y)
      const bc = edge(b, c, x, y)
      const ca = edge(c, a, x, y)
      if ((ab > 0 || (ab === 0 && ownsAb)) && (bc > 0 || (bc === 0 && ownsBc)) && (ca > 0 || (ca === 0 && ownsCa))) {
        covered[row * PICTURE + column] = 1
      }
    }
  }
}

/** Every triangle must lie in front of the camera; nothing is clipped. */
export const openPixels = (triangles: ReadonlyArray<Triangle>, camera: Camera, subpixelBits: number): number => {
  const project = projectorOf(camera, subpixelBits)
  const covered = new Uint8Array(PICTURE * PICTURE)
  for (const [a, b, c] of triangles) {
    fillTriangle(covered, project(a), project(b), project(c), subpixelBits)
  }
  return covered.filter((value) => value === 0).length
}
