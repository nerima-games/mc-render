import { describe, expect, it } from 'vitest'
import { triangleNormals, writeTriangleNormals } from '../src/application/triangle-normal.js'

describe('triangle normals', () => {
  it('writes the normalized cross product to each vertex', () => {
    expect(triangleNormals(Float32Array.of(
      0, 0, 0,
      1, 0, 0,
      0, 1, 0,
    ))).toStrictEqual(Float32Array.of(
      0, 0, 1,
      0, 0, 1,
      0, 0, 1,
    ))
  })

  it('uses zero for missing positions in an incomplete triangle', () => {
    const normals = new Float32Array(9)
    writeTriangleNormals(Float32Array.of(0, 0, 0), normals)
    expect(normals).toStrictEqual(new Float32Array(9))
  })
})
