import { expect, test } from '@playwright/test'

type PixelContext = {
  readonly RGBA: number
  readonly UNSIGNED_BYTE: number
  readPixels: (...args: [number, number, number, number, number, number, Uint8Array]) => void
}
type PixelCanvas = { getContext: (kind: 'webgl2') => PixelContext }
type BrowserDocument = { createElement: (tag: 'canvas') => PixelCanvas; body: { replaceChildren: (canvas: PixelCanvas) => void } }

const TEST_SIZE = 128
const TEST_ZERO = 0
const TEST_ONE = 1
const TEST_TWO = 2
const TEST_CHANNELS = 4
const TEST_RED = 255
const TEST_HALF = 0.5
const SETTINGS = { CHANNELS: TEST_CHANNELS, HALF: TEST_HALF, ONE: TEST_ONE, RED: TEST_RED, SIZE: TEST_SIZE, TWO: TEST_TWO, ZERO: TEST_ZERO }

test.use({ launchOptions: { args: ['--mute-audio', '--enable-webgl', '--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=swiftshader-webgl'] } })

test('production camera attachments and presentation draw correctly', async ({ page }) => {
  await page.goto('http://127.0.0.1:5182/apps/shader-probe/')
  const result = await page.evaluate(async (settings) => {
    const { CHANNELS, HALF, ONE, RED, SIZE, TWO, ZERO } = settings
    const paths = { effect: '/node_modules/effect/dist/index.js', production: '/src/application/world-renderer-production.ts', root: '/src/index.ts', three: '/node_modules/three/build/three.module.js' }
    const [root, production, THREE, { Effect }] = await Promise.all([import(paths.root), import(paths.production), import(paths.three), import(paths.effect)])
    const graph: { camera?: InstanceType<typeof THREE.PerspectiveCamera>; scene?: InstanceType<typeof THREE.Scene> } = {}
    const surface = {
      ...THREE,
      PerspectiveCamera: class extends THREE.PerspectiveCamera { constructor(...args: ConstructorParameters<typeof THREE.PerspectiveCamera>) { super(...args); graph.camera = this } },
      Scene: class extends THREE.Scene { constructor() { super(); graph.scene = this } },
    }
    const makeCanvas = () => {
      const { document } = globalThis as unknown as { document: BrowserDocument }
      const canvas = document.createElement('canvas')
      document.body.replaceChildren(canvas)
      return canvas
    }
    const capture = async (renderer: Awaited<ReturnType<typeof Effect.runPromise>>, canvas: PixelCanvas) => {
      await Effect.runPromise(renderer.draw(root.mirroredCameraState(undefined)))
      const gl = canvas.getContext('webgl2')
      const pixels = new Uint8Array(SIZE * SIZE * CHANNELS)
      gl.readPixels(ZERO, ZERO, SIZE, SIZE, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
      return pixels
    }
    const compareCamera = async (browser: boolean) => {
      const canvas = makeCanvas()
      let effect = root.makeProductionWorldRenderer(surface, canvas, { height: SIZE, width: SIZE }, new THREE.Texture())
      if (browser) { effect = production.makeProductionWorldRenderer(surface, canvas, { height: SIZE, width: SIZE }, new THREE.Texture(), {}, surface) }
      const renderer = await Effect.runPromise(effect)
      const renderPair = async () => {
        const inspect = (withCamera: Uint8Array, withoutCamera: Uint8Array) => {
          const isRed = (index: number) => withCamera[index] === RED && withCamera[index + ONE] === ZERO && withCamera[index + TWO] === ZERO
          return {
            backgroundVisible: withCamera.some((_value, index) => index % CHANNELS === ZERO && !isRed(index)),
            changed: withCamera.some((value, index) => value !== withoutCamera[index]),
            redVisible: withCamera.some((_value, index) => index % CHANNELS === ZERO && isRed(index)),
          }
        }
        const marker = new THREE.Mesh(new THREE.PlaneGeometry(HALF, HALF), new THREE.MeshBasicMaterial({ color: 0xff0000 }))
        const finish = async () => { await Effect.runPromise(renderer.dispose); marker.geometry.dispose(); marker.material.dispose() }
        marker.position.z = -ONE
        await Effect.runPromise(renderer.attachSceneObject(marker))
        const withCamera = await capture(renderer, canvas)
        graph.scene!.remove(graph.camera!)
        const withoutCamera = await capture(renderer, canvas)
        await finish()
        return inspect(withCamera, withoutCamera)
      }
      return renderPair()
    }
    const redAttachment = async () => {
      const canvas = makeCanvas()
      const renderer = await Effect.runPromise(root.makeProductionWorldRenderer(surface, canvas, { height: SIZE, width: SIZE }, new THREE.Texture()))
      const object = new THREE.Mesh(new THREE.PlaneGeometry(HALF, HALF), new THREE.MeshBasicMaterial({ color: 0xff0000 }))
      object.position.z = -ONE
      await Effect.runPromise(renderer.attachCameraObject(object))
      const pixels = await capture(renderer, canvas)
      await Effect.runPromise(renderer.dispose)
      object.geometry.dispose()
      object.material.dispose()
      return pixels.some((value, index) => index % CHANNELS === ZERO && value === RED && pixels[index + ONE] === ZERO && pixels[index + TWO] === ZERO)
    }
    return { browser: await compareCamera(true), redVisible: await redAttachment(), root: await compareCamera(false) }
  }, SETTINGS)
  expect(result.redVisible).toBe(true)
  expect(result.browser.changed).toBe(true)
  expect(result.root.changed).toBe(false)
  expect(result.root.redVisible).toBe(true)
  expect(result.root.backgroundVisible).toBe(true)
})
