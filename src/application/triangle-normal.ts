const ZERO = 0
const ONE = 1
const TWO = 2
const THREE = 3
const TRIANGLE_COMPONENTS = THREE * THREE
const SECOND_VERTEX_OFFSET = THREE
const THIRD_VERTEX_OFFSET = TWO * THREE
const ZERO_NORMAL = [ZERO, ZERO, ZERO] as const

type Vector = readonly [number, number, number]

const readPosition = (positions: Float32Array, index: number): number =>
  positions.subarray(index, index + ONE).reduce((_previous, value) => value, ZERO)

const edgeFrom = (positions: Float32Array, offset: number, vertexOffset: number): Vector => [
  readPosition(positions, offset + vertexOffset) - readPosition(positions, offset),
  readPosition(positions, offset + vertexOffset + ONE) - readPosition(positions, offset + ONE),
  readPosition(positions, offset + vertexOffset + TWO) - readPosition(positions, offset + TWO),
]

const cross = ([abx, aby, abz]: Vector, [acx, acy, acz]: Vector): Vector => [
  aby * acz - abz * acy,
  abz * acx - abx * acz,
  abx * acy - aby * acx,
]

const normalForTriangle = (positions: Float32Array, offset: number): Vector => {
  const [nx, ny, nz] = cross(
    edgeFrom(positions, offset, SECOND_VERTEX_OFFSET),
    edgeFrom(positions, offset, THIRD_VERTEX_OFFSET),
  )
  const magnitude = Math.hypot(nx, ny, nz)
  if (magnitude === ZERO) { return ZERO_NORMAL }
  return [nx / magnitude, ny / magnitude, nz / magnitude]
}

export const writeTriangleNormals = (positions: Float32Array, normals: Float32Array): void => {
  for (let offset = ZERO; offset < positions.length; offset += TRIANGLE_COMPONENTS) {
    const normal = normalForTriangle(positions, offset)
    normals.set(normal, offset)
    normals.set(normal, offset + SECOND_VERTEX_OFFSET)
    normals.set(normal, offset + THIRD_VERTEX_OFFSET)
  }
}

export const triangleNormals = (positions: Float32Array): Float32Array => {
  const normals = new Float32Array(positions.length)
  writeTriangleNormals(positions, normals)
  return normals
}
