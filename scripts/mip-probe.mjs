import { chromium } from '@playwright/test'
import { createServer } from 'vite'

const server = await createServer({ server: { port: 5182, strictPort: true } })
await server.listen()
const browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--enable-webgl', '--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=swiftshader-webgl'] })
try {
  const page = await browser.newPage()
  await page.goto('http://127.0.0.1:5182/')
  const result = await page.evaluate(async () => {
    const { chunkFragmentShader } = await import('/src/domain/chunk-shader.ts')
    const canvas = document.createElement('canvas')
    canvas.width = 128
    canvas.height = 16
    const gl = canvas.getContext('webgl2')
    if (!gl) throw new Error('WebGL2 unavailable')
    const vertex = `#version 300 es
in vec2 position;
varying vec2 vUv; varying vec3 vColor; varying float vTileIndex; varying float vFaceBrightness; varying float vFogDepth;
void main() { gl_Position = vec4(position, 0., 1.); vUv = vec2(position.x + 1.02, (position.y + 1.) * .25); vColor = vec3(1.); vTileIndex = 0.; vFaceBrightness = 1.; vFogDepth = 0.; }`
    function shader(type, source) {
      const value = gl.createShader(type)
      gl.shaderSource(value, source)
      gl.compileShader(value)
      if (!gl.getShaderParameter(value, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(value))
      return value
    }
    const program = gl.createProgram()
    gl.attachShader(program, shader(gl.VERTEX_SHADER, vertex.replaceAll('varying ', 'out ')))
    const original = chunkFragmentShader()
    const sample = 'texture2D(uAtlas, mix(lo, hi, inTile))'
    if (!original.includes(sample)) throw new Error('atlas sample not found')
    const corrected = original.replace(sample, 'textureGrad(uAtlas, mix(lo, hi, inTile), dFdx(vUv) * TILE_UV_SPAN, dFdy(vUv) * TILE_UV_SPAN)')
    const prefix = '#version 300 es\nprecision highp float;\n#define varying in\nout vec4 outputColor;\n#define gl_FragColor outputColor\n'
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, prefix + corrected))
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program))
    gl.useProgram(program)
    const buffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW)
    const location = gl.getAttribLocation(program, 'position')
    gl.enableVertexAttribArray(location)
    gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0)
    const texture = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, texture)
    for (let level = 0, size = 512; size >= 1; level++, size /= 2) {
      const pixels = new Uint8Array(size * size * 4)
      for (let i = 0; i < pixels.length; i += 4) { pixels[i] = level === 0 ? 255 : 0; pixels[i + 1] = level === 0 ? 0 : 255; pixels[i + 3] = 255 }
      gl.texImage2D(gl.TEXTURE_2D, level, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.uniform1f(gl.getUniformLocation(program, 'uSunIntensity'), 1)
    gl.uniform1f(gl.getUniformLocation(program, 'uFogNear'), 1)
    gl.uniform1f(gl.getUniformLocation(program, 'uFogFar'), 2)
    gl.viewport(0, 0, 128, 16)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    const pixels = new Uint8Array(128 * 16 * 4)
    gl.readPixels(0, 0, 128, 16, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
    const row = Array.from({ length: 128 }, (_, x) => Array.from(pixels.slice((8 * 128 + x) * 4, (8 * 128 + x) * 4 + 4)))
    return { boundary: row.slice(61, 67), greenCount: row.filter(pixel => pixel[1] > pixel[0]).length, error: gl.getError() }
  })
  console.log(JSON.stringify(result))
  if (result.error !== 0 || result.greenCount !== 0) process.exitCode = 1
} finally {
  await browser.close()
  await server.close()
}
