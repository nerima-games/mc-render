import { chunkFragmentShader } from '../../src/domain/chunk-shader.ts'
import { translucentChunkShaderSource } from '../../src/domain/translucent-chunk-shader.ts'

const SIZE = 128
const SAMPLE = 32
const RGBA = 4
const canvas = document.createElement('canvas')
canvas.width = SIZE
canvas.height = SIZE
const gl = canvas.getContext('webgl2')
if (gl === null) {
  throw new Error('WebGL2 unavailable for mip seam probe')
}

const vertexSource = `#version 300 es
in vec2 position;
out vec2 vUv; out vec3 vColor; out float vTileIndex; out float vFaceBrightness; out float vFogDepth;
out float vWaterSurface; out vec3 vWorldPosition; out vec4 vClipPosition; out vec3 vNormal;
out vec2 vFluidDirection; out float vFluidFalling;
void main() {
  gl_Position = vec4(position, 0., 1.);
  vUv = position + vec2(1.02);
  vColor = vec3(1.);
  vTileIndex = 0.;
  vFaceBrightness = 1.;
  vFogDepth = 0.;
  vWaterSurface = 0.;
  vWorldPosition = vec3(0.);
  vClipPosition = gl_Position;
  vNormal = vec3(0., 1., 0.);
  vFluidDirection = vec2(0.);
  vFluidFalling = 0.;
}`
const fragmentPrefix = `#version 300 es
precision highp float;
#define varying in
#define texture2D texture
out vec4 outputColor;
#define gl_FragColor outputColor
`

const compile = (type, source) => {
  const shader = gl.createShader(type)
  if (shader === null) {
    throw new Error('Cannot allocate shader')
  }
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader))
  }
  return shader
}

const program = gl.createProgram()
if (program === null) {
  throw new Error('Cannot allocate program')
}
gl.attachShader(program, compile(gl.VERTEX_SHADER, vertexSource))
const fragmentShader = new URLSearchParams(window.location.search).has('translucent-mip')
  ? translucentChunkShaderSource().fragmentShader
  : chunkFragmentShader()
gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragmentPrefix + fragmentShader))
gl.linkProgram(program)
if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
  throw new Error(gl.getProgramInfoLog(program))
}
gl.useProgram(program)

const buffer = gl.createBuffer()
gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
const position = gl.getAttribLocation(program, 'position')
gl.enableVertexAttribArray(position)
gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0)

const texture = gl.createTexture()
gl.bindTexture(gl.TEXTURE_2D, texture)
for (let level = 0, size = 512; size >= 1; level += 1, size /= 2) {
  const pixels = new Uint8Array(size * size * RGBA)
  for (let offset = 0; offset < pixels.length; offset += RGBA) {
    pixels[offset] = level === 0 ? 255 : 0
    pixels[offset + 1] = level === 0 ? 0 : 255
    pixels[offset + 3] = 255
  }
  gl.texImage2D(gl.TEXTURE_2D, level, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
}
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_LINEAR)
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
gl.uniform1f(gl.getUniformLocation(program, 'uSunIntensity'), 1)
gl.uniform1f(gl.getUniformLocation(program, 'uFogNear'), 1)
gl.uniform1f(gl.getUniformLocation(program, 'uFogFar'), 2)
gl.viewport(0, 0, SIZE, SIZE)
gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)

const pixels = new Uint8Array(SIZE * SIZE * RGBA)
gl.readPixels(0, 0, SIZE, SIZE, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
const greenAt = (x, y) => {
  const offset = (y * SIZE + x) * RGBA
  return pixels[offset + 1] > pixels[offset]
}
let greenCount = 0
let redCount = 0
for (let coordinate = 0; coordinate < SIZE; coordinate += 1) {
  greenCount += Number(greenAt(coordinate, SAMPLE)) + Number(greenAt(SAMPLE, coordinate))
  for (const [x, y] of [[coordinate, SAMPLE], [SAMPLE, coordinate]]) {
    const offset = (y * SIZE + x) * RGBA
    redCount += Number(pixels[offset] === 255 && pixels[offset + 1] === 0)
  }
}
const MINIFIED_SIZE = 4
gl.viewport(0, 0, MINIFIED_SIZE, MINIFIED_SIZE)
gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
const minified = new Uint8Array(RGBA)
gl.readPixels(1, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, minified)
document.body.dataset['mipSeamProbe'] = JSON.stringify({ greenCount, redCount, minifiedGreen: minified[1] > minified[0], error: gl.getError() })
