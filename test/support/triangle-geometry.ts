import { Vector3 } from 'three'

const ZERO = 0
const ONE = 1
const TWO = 2
const THREE = 3
const TRIANGLE_VERTEX_COUNT = THREE
const POSITION_COMPONENT_COUNT = THREE
const UV_COMPONENT_COUNT = TWO
const TRIANGLE_COMPONENT_COUNT = TRIANGLE_VERTEX_COUNT * POSITION_COMPONENT_COUNT
const UV_TOLERANCE = 1e-6
const NORMAL_TOLERANCE = 1e-6

type Facing = Readonly<{ kind: 'camera' }> | Readonly<{ center: Vector3; kind: 'outward' }>

const pointAt = (positions: ArrayLike<number>, vertexOffset: number): Vector3 => new Vector3(
  positions[vertexOffset] ?? ZERO,
  positions[vertexOffset + ONE] ?? ZERO,
  positions[vertexOffset + TWO] ?? ZERO,
)

const normalForPoints = (first: Vector3, second: Vector3, third: Vector3): Vector3 =>
  new Vector3().crossVectors(new Vector3().subVectors(second, first), new Vector3().subVectors(third, first))

const facesRequestedDirection = (normal: Vector3, first: Vector3, second: Vector3, third: Vector3, facing: Facing, allowDegenerate: boolean): boolean => {
  if (normal.lengthSq() === ZERO) { return allowDegenerate }
  if (facing.kind === 'camera') { return normal.z > ZERO }
  const center = new Vector3().add(first).add(second).add(third).multiplyScalar(ONE / TRIANGLE_VERTEX_COUNT)
  return normal.dot(center.sub(facing.center)) > ZERO
}

const normalAttributeMatchesTriangle = (
  normals: ArrayLike<number>,
  triangleOffset: number,
  expected: Vector3,
): boolean => {
  const expectedNormal = expected.clone()
  if (expectedNormal.lengthSq() !== ZERO) { expectedNormal.normalize() }
  for (let vertex = ZERO; vertex < TRIANGLE_VERTEX_COUNT; vertex += ONE) {
    const actual = pointAt(normals, triangleOffset + vertex * POSITION_COMPONENT_COUNT)
    if (!Number.isFinite(actual.lengthSq()) || actual.distanceTo(expectedNormal) > NORMAL_TOLERANCE) { return false }
  }
  return true
}

export const triangleSoupHasNormalsFacing = (
  positions: ArrayLike<number> | undefined,
  normals: ArrayLike<number> | undefined,
  facing: Facing,
  allowDegenerate = false,
): boolean => {
  if (positions === undefined || normals === undefined || positions.length === ZERO || positions.length !== normals.length ||
    positions.length % TRIANGLE_COMPONENT_COUNT !== ZERO) { return false }
  for (let offset = ZERO; offset < positions.length; offset += TRIANGLE_COMPONENT_COUNT) {
    const first = pointAt(positions, offset)
    const second = pointAt(positions, offset + POSITION_COMPONENT_COUNT)
    const third = pointAt(positions, offset + POSITION_COMPONENT_COUNT * TWO)
    const normal = normalForPoints(first, second, third)
    if (!facesRequestedDirection(normal, first, second, third, facing, allowDegenerate) ||
      !normalAttributeMatchesTriangle(normals, offset, normal)) { return false }
  }
  return true
}

export const indexedTrianglesHaveOutwardNormals = (
  positions: ArrayLike<number> | undefined,
  indices: ArrayLike<number> | undefined,
  normals: ArrayLike<number> | undefined,
): boolean => {
  if (positions === undefined || indices === undefined || normals === undefined || positions.length === ZERO || indices.length === ZERO ||
    normals.length !== positions.length || indices.length % TRIANGLE_VERTEX_COUNT !== ZERO) { return false }
  for (let offset = ZERO; offset < indices.length; offset += TRIANGLE_VERTEX_COUNT) {
    const first = pointAt(positions, (indices[offset] ?? ZERO) * POSITION_COMPONENT_COUNT)
    const second = pointAt(positions, (indices[offset + ONE] ?? ZERO) * POSITION_COMPONENT_COUNT)
    const third = pointAt(positions, (indices[offset + TWO] ?? ZERO) * POSITION_COMPONENT_COUNT)
    const normal = normalForPoints(first, second, third)
    const center = new Vector3().add(first).add(second).add(third).multiplyScalar(ONE / TRIANGLE_VERTEX_COUNT)
    if (normal.lengthSq() === ZERO || normal.dot(center) <= ZERO) { return false }
    for (const vertex of [indices[offset], indices[offset + ONE], indices[offset + TWO]]) {
      const actual = pointAt(normals, (vertex ?? ZERO) * POSITION_COMPONENT_COUNT)
      if (!Number.isFinite(actual.lengthSq()) || actual.distanceTo(normal.clone().normalize()) > NORMAL_TOLERANCE) { return false }
    }
  }
  return true
}

type CoordinateRange = Readonly<{ minimum: number; size: number }>

const coordinateRange = (positions: ArrayLike<number>, axis: number, vertexCount: number): CoordinateRange => {
  const values = Array.from({ length: vertexCount }, (_unused, vertex) => positions[vertex * POSITION_COMPONENT_COUNT + axis] ?? ZERO)
  const minimum = Math.min(...values)
  return { minimum, size: Math.max(...values) - minimum }
}

export const faceUvsMatchPositionCoordinates = (
  positions: ArrayLike<number> | undefined,
  uvs: ArrayLike<number> | undefined,
  uAxis: number,
  vAxis: number,
): boolean => {
  if (positions === undefined || uvs === undefined || positions.length % POSITION_COMPONENT_COUNT !== ZERO ||
    uvs.length * POSITION_COMPONENT_COUNT !== positions.length * UV_COMPONENT_COUNT) { return false }
  const vertexCount = positions.length / POSITION_COMPONENT_COUNT
  if (vertexCount === ZERO) { return false }
  const uRange = coordinateRange(positions, uAxis, vertexCount)
  const vRange = coordinateRange(positions, vAxis, vertexCount)
  if (uRange.size === ZERO || vRange.size === ZERO) { return false }
  for (let vertex = ZERO; vertex < vertexCount; vertex += ONE) {
    const positionOffset = vertex * POSITION_COMPONENT_COUNT
    const uvOffset = vertex * UV_COMPONENT_COUNT
    const expectedU = ((positions[positionOffset + uAxis] ?? ZERO) - uRange.minimum) / uRange.size
    const expectedV = ((positions[positionOffset + vAxis] ?? ZERO) - vRange.minimum) / vRange.size
    if (Math.abs(expectedU - (uvs[uvOffset] ?? ZERO)) > UV_TOLERANCE ||
      Math.abs(expectedV - (uvs[uvOffset + ONE] ?? ZERO)) > UV_TOLERANCE) { return false }
  }
  return true
}
