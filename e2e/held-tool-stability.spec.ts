import { expect, test } from '@playwright/test'

test.use({
  launchOptions: {
    args: ['--mute-audio', '--enable-webgl', '--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=swiftshader-webgl'],
  },
})

const CAPTURE_COUNT = 5
const FIRST_CAPTURE = 0
const COUNT_STEP = 1
const MIN_COLOR_COUNT = 2
const TEST_WIDTH = 640
const TEST_HEIGHT = 480
const TEST_SIDE = 128
const TEST_ZERO = 0
const TEST_ONE = 1
const TEST_TWO = 2
const TEST_FOUR = 4
const TEST_SEVEN = 7
const TEST_FOV = 75
const TEST_NEAR = 0.1
const TEST_FAR = 100
const TEST_CLEAR_COLOR = 0x6988aa
const SETTINGS = { CLEAR_COLOR: TEST_CLEAR_COLOR, FAR: TEST_FAR, FOUR: TEST_FOUR, FOV: TEST_FOV, HEIGHT: TEST_HEIGHT, NEAR: TEST_NEAR, ONE: TEST_ONE, SEVEN: TEST_SEVEN, SIDE: TEST_SIDE, TWO: TEST_TWO, WIDTH: TEST_WIDTH, ZERO: TEST_ZERO }

for (const kind of ['map', 'compass', 'clock', 'spyglass'] as const) {
test(`held ${kind} remains pixel-identical across five repeated captures`, async ({ page }) => {
  await page.goto('http://127.0.0.1:5182/apps/shader-probe/')
  await page.evaluate(async (settings) => {
    const { CLEAR_COLOR, FAR, FOV, FOUR, HEIGHT, NEAR, ONE, SEVEN, SIDE, TWO, WIDTH, ZERO } = settings
    const browser = globalThis as unknown as { document: { body: { replaceChildren: () => void; append: (element: unknown) => void } } }
    const modulePaths = { component: '/src/application/held-tool-renderer.ts', three: '/node_modules/three/build/three.module.js' }
    const [THREE, { createHeldToolRenderer }] = await Promise.all([import(modulePaths.three), import(modulePaths.component)])
    const configureCanvas = () => {
      browser.document.body.replaceChildren()
      const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true })
      renderer.setSize(WIDTH, HEIGHT)
      renderer.setClearColor(CLEAR_COLOR)
      browser.document.body.append(renderer.domElement)
      return renderer
    }
    const countColors = (renderer: InstanceType<typeof THREE.WebGLRenderer>) => {
      const context = renderer.getContext()
      const bytes = new Uint8Array(WIDTH * HEIGHT * FOUR)
      context.readPixels(ZERO, ZERO, WIDTH, HEIGHT, context.RGBA, context.UNSIGNED_BYTE, bytes)
      const colors = new Set<string>()
      for (let index = ZERO; index < bytes.length; index += FOUR) {
        colors.add(`${bytes[index]},${bytes[index + ONE]},${bytes[index + TWO]}`)
      }
      return colors.size
    }
    const setupWorld = () => {
      const renderer = configureCanvas()
      const scene = new THREE.Scene()
      const camera = new THREE.PerspectiveCamera(FOV, WIDTH / HEIGHT, NEAR, FAR)
      scene.add(camera)
      return { camera, renderer, scene }
    }
    const prepareScene = () => {
      const { camera, renderer, scene } = setupWorld()
      const held = createHeldToolRenderer(THREE)
      camera.add(held.object)
      const pixels = Array.from({ length: SIDE * SIDE }, (_unused, index) => {
        if (index % SEVEN === ZERO) { return null }
        return FOUR + index % FOUR
      })
      const views = {
        clock: { clock: { dayFraction: 0.25, kind: 'time' }, kind: 'clock' },
        compass: { compass: { bearingRadians: ONE, kind: 'target' }, kind: 'compass' },
        map: { kind: 'map', map: { center: { x: ZERO, z: ZERO }, dimension: 'overworld', pixels, scale: ZERO }, player: { x: ONE, z: TWO }, playerDimension: 'overworld' },
        spyglass: { active: true, kind: 'spyglass' },
      }
      const view = views[settings.kind]
      const renderHeldMap = () => {
        held.update({ aspect: WIDTH / HEIGHT, effectiveFov: FOV, spinRadians: ZERO, view })
        renderer.render(scene, camera)
      }
      Object.assign(globalThis, { countColors: () => countColors(renderer), renderHeldMap })
      renderHeldMap()
    }
    prepareScene()
  }, { ...SETTINGS, kind })
  const canvas = page.locator('canvas')
  const colors = await page.evaluate(() => Reflect.get(globalThis, 'countColors')())
  if (kind === 'spyglass') { expect(colors).toBeGreaterThan(TEST_ONE) }
  else { expect(colors).toBeGreaterThan(MIN_COLOR_COUNT) }
  const reference = await canvas.screenshot()
  const compare = async (count: number): Promise<void> => {
    if (count === CAPTURE_COUNT) { return }
    await page.evaluate(() => Reflect.get(globalThis, 'renderHeldMap')())
    expect((await canvas.screenshot()).equals(reference)).toBe(true)
    await compare(count + COUNT_STEP)
  }
  await compare(FIRST_CAPTURE)
})
}
