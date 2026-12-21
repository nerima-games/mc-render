import { HELD_TOOL_SIDE, type HeldToolViewEncoded, heldToolPixels } from '../domain/held-tool-view.js'
import {
  type PresentationBasicMaterial, type PresentationMaterial, type PresentationObject3D, RENDER_PRESENTATION_SIDE,
  type RenderPresentationSurface, makePresentationColor, makePresentationItemSize,
} from './render-presentation-surface.js'
import type { RenderPresentationTexture } from './render-presentation-assets.js'
import { Result } from 'effect'
import type { ThreeBufferGeometry } from './three-surface.js'

type MutableTexture = RenderPresentationTexture & { needsUpdate: boolean; generateMipmaps: boolean; magFilter: number; minFilter: number; dispose: () => void }
type HeldToolSurface<TTexture extends RenderPresentationTexture, TGeometry extends ThreeBufferGeometry, TBasic extends PresentationBasicMaterial<TTexture>, TLine extends PresentationMaterial, TPoints extends PresentationMaterial> =
  RenderPresentationSurface<TTexture, TGeometry, TBasic, TLine, TPoints> & {
    readonly DataTexture: new (data: Uint8Array, width: number, height: number) => TTexture & MutableTexture
    readonly NearestFilter: number
  }
type AttributeSurface = Pick<RenderPresentationSurface, 'BufferAttribute'>
type ToolFrame = Readonly<{ view: HeldToolViewEncoded; spinRadians: number; effectiveFov: number; aspect: number }>
type ToolError = Readonly<{ kind: 'invalid-held-tool' }>
type Rectangle = Readonly<{ left: number; right: number; top: number; bottom: number; depth: number }>
type Dimensions = Readonly<{ halfWidth: number; halfHeight: number; depth: number }>
type ItemResource = Readonly<{ object: PresentationObject3D; geometry: ThreeBufferGeometry; material: PresentationMaterial }>
type Resources = Readonly<{ object: PresentationObject3D; item: ItemResource; mask: ItemResource; data: Uint8Array; texture: MutableTexture }>

const ZERO = 0
const ONE = 1
const TWO = 2
const THREE = 3
const CHANNELS = 4
const SEGMENTS = 64
const CIRCLE_FRACTION = 0.82
const OUTER_EXPANSION = 1.01
const WHITE = 0xffffff
const BLACK = 0
const ITEM_ORDER = 110
const MASK_ORDER = 120
const ITEM_LEFT = 0.08
const ITEM_RIGHT = 0.92
const ITEM_TOP = -0.11
const ITEM_BOTTOM = -0.95
const DEPTH = -0.2
const MAX_FOV = 180
const HALF_TURN = 360
const UV = new Float32Array([ZERO, ONE, ONE, ONE, ONE, ZERO, ZERO, ONE, ONE, ZERO, ZERO, ZERO])

const quad = ({ left, right, top, bottom, depth }: Rectangle): Float32Array =>
  new Float32Array([left, bottom, depth, right, bottom, depth, right, top, depth, left, bottom, depth, right, top, depth, left, top, depth])

const curtainPoint = (angle: number, bounds: Dimensions): readonly [number, number, number, number] => {
  const x = Math.cos(angle)
  const y = Math.sin(angle)
  const radius = Math.min(bounds.halfWidth, bounds.halfHeight) * CIRCLE_FRACTION
  const distance = Math.min(bounds.halfWidth / Math.abs(x), bounds.halfHeight / Math.abs(y)) * OUTER_EXPANSION
  return [x * radius, y * radius, x * distance, y * distance]
}

const curtain = (bounds: Dimensions): Float32Array => {
  const vertices: number[] = []
  for (let index = ZERO; index < SEGMENTS; index += ONE) {
    const first = index * Math.PI * TWO / SEGMENTS
    const second = (index + ONE) * Math.PI * TWO / SEGMENTS
    const [innerX, innerY, outerX, outerY] = curtainPoint(first, bounds)
    const [nextInnerX, nextInnerY, nextOuterX, nextOuterY] = curtainPoint(second, bounds)
    vertices.push(innerX, innerY, bounds.depth, outerX, outerY, bounds.depth, nextOuterX, nextOuterY, bounds.depth,
      innerX, innerY, bounds.depth, nextOuterX, nextOuterY, bounds.depth, nextInnerX, nextInnerY, bounds.depth)
  }
  return new Float32Array(vertices)
}

export type HeldToolRenderer = Readonly<{
  object: PresentationObject3D
  update: (frame: ToolFrame) => Result.Result<void, ToolError>
  dispose: () => void
}>

const makeItem = <TTexture extends RenderPresentationTexture, TGeometry extends ThreeBufferGeometry, TBasic extends PresentationBasicMaterial<TTexture>, TLine extends PresentationMaterial, TPoints extends PresentationMaterial>(
  surface: HeldToolSurface<TTexture, TGeometry, TBasic, TLine, TPoints>, texture: TTexture & MutableTexture,
): ItemResource => {
  const geometry = new surface.BufferGeometry()
  geometry.setAttribute('uv', new surface.BufferAttribute(UV, makePresentationItemSize(TWO)))
  const material = new surface.MeshBasicMaterial({ color: makePresentationColor(WHITE), depthTest: false, depthWrite: false, map: texture, side: RENDER_PRESENTATION_SIDE.double, transparent: true })
  const object = new surface.Mesh(geometry, material)
  Object.assign(object, { renderOrder: ITEM_ORDER })
  return { geometry, material, object }
}

const makeMask = <TTexture extends RenderPresentationTexture, TGeometry extends ThreeBufferGeometry, TBasic extends PresentationBasicMaterial<TTexture>, TLine extends PresentationMaterial, TPoints extends PresentationMaterial>(
  surface: HeldToolSurface<TTexture, TGeometry, TBasic, TLine, TPoints>,
): ItemResource => {
  const geometry = new surface.BufferGeometry()
  const material = new surface.MeshBasicMaterial({ color: makePresentationColor(BLACK), depthTest: false, depthWrite: false, side: RENDER_PRESENTATION_SIDE.double })
  const object = new surface.Mesh(geometry, material)
  Object.assign(object, { renderOrder: MASK_ORDER })
  return { geometry, material, object }
}

const makeResources = <TTexture extends RenderPresentationTexture, TGeometry extends ThreeBufferGeometry, TBasic extends PresentationBasicMaterial<TTexture>, TLine extends PresentationMaterial, TPoints extends PresentationMaterial>(
  surface: HeldToolSurface<TTexture, TGeometry, TBasic, TLine, TPoints>,
): Resources => {
  const data = new Uint8Array(HELD_TOOL_SIDE * HELD_TOOL_SIDE * CHANNELS)
  const texture = new surface.DataTexture(data, HELD_TOOL_SIDE, HELD_TOOL_SIDE)
  const object = new surface.Group()
  Object.assign(texture, { generateMipmaps: false, magFilter: surface.NearestFilter, minFilter: surface.NearestFilter })
  const item = makeItem<TTexture, TGeometry, TBasic, TLine, TPoints>(surface, texture)
  const mask = makeMask<TTexture, TGeometry, TBasic, TLine, TPoints>(surface)
  object.add(item.object, mask.object)
  item.object.visible = false
  mask.object.visible = false
  return { data, item, mask, object, texture }
}

const updateGeometry = (surface: AttributeSurface, resources: Resources, dimensions: Dimensions): void => {
  const { halfWidth, halfHeight, depth } = dimensions
  const box = { bottom: halfHeight * ITEM_BOTTOM, depth, left: halfWidth * ITEM_LEFT, right: halfWidth * ITEM_RIGHT, top: halfHeight * ITEM_TOP }
  resources.item.geometry.setAttribute('position', new surface.BufferAttribute(quad(box), makePresentationItemSize(THREE)))
  resources.mask.geometry.setAttribute('position', new surface.BufferAttribute(curtain(dimensions), makePresentationItemSize(THREE)))
}

const dimensionsFor = (frame: ToolFrame): Dimensions => {
  const halfHeight = Math.tan(frame.effectiveFov * Math.PI / HALF_TURN) * -DEPTH
  return { depth: DEPTH, halfHeight, halfWidth: halfHeight * frame.aspect }
}

const validFrame = (frame: ToolFrame): boolean => Number.isFinite(frame.effectiveFov) && frame.effectiveFov > ZERO &&
  frame.effectiveFov < MAX_FOV && Number.isFinite(frame.aspect) && frame.aspect > ZERO

const clearVisibility = (resources: Resources): void => {
  resources.item.object.visible = false
  resources.mask.object.visible = false
}

const setVisibility = (resources: Resources, view: HeldToolViewEncoded): void => {
  resources.item.object.visible = view.kind !== 'none' && (view.kind !== 'spyglass' || !view.active)
  resources.mask.object.visible = view.kind === 'spyglass' && view.active
}

const uploadPixels = (resources: Resources, pixels: Uint8Array): void => {
  resources.data.set(pixels)
  resources.texture.needsUpdate = true
}

const updateResources = (surface: AttributeSurface, resources: Resources, frame: ToolFrame): Result.Result<void, ToolError> => {
  clearVisibility(resources)
  const pixels = heldToolPixels(frame.view, frame.spinRadians)
  if (Result.isFailure(pixels)) { return Result.fail(pixels.failure) }
  if (!validFrame(frame)) { return Result.fail({ kind: 'invalid-held-tool' }) }
  uploadPixels(resources, pixels.success)
  updateGeometry(surface, resources, dimensionsFor(frame))
  setVisibility(resources, frame.view)
  return Result.succeed(undefined)
}

const disposeResources = (resources: Resources): void => {
  resources.object.remove(resources.item.object, resources.mask.object)
  resources.item.geometry.dispose()
  resources.mask.geometry.dispose()
  resources.item.material.dispose()
  resources.mask.material.dispose()
  resources.texture.dispose()
}

export const createHeldToolRenderer = <TTexture extends RenderPresentationTexture, TGeometry extends ThreeBufferGeometry, TBasic extends PresentationBasicMaterial<TTexture>, TLine extends PresentationMaterial, TPoints extends PresentationMaterial>(
  surface: HeldToolSurface<TTexture, TGeometry, TBasic, TLine, TPoints>,
): HeldToolRenderer => {
  const resources = makeResources<TTexture, TGeometry, TBasic, TLine, TPoints>(surface)
  return { dispose: () => disposeResources(resources), object: resources.object, update: (frame) => updateResources(surface, resources, frame) }
}
