import { HELD_TOOL_SIDE, type HeldToolViewEncoded, heldToolPixels } from '../domain/held-tool-view.js'
import {
  type PresentationBasicMaterial, type PresentationItemSize, type PresentationMaterial, type PresentationObject3D,
  RENDER_PRESENTATION_SIDE, type RenderPresentationSurface, makePresentationColor, makePresentationItemSize,
} from './render-presentation-surface.js'
import type { ThreeBufferGeometry, ThreeDynamicBufferAttribute } from './three-surface.js'
import type { RenderPresentationTexture } from './render-presentation-assets.js'
import { Result } from 'effect'

type MutableTexture = RenderPresentationTexture & { needsUpdate: boolean; generateMipmaps: boolean; magFilter: number; minFilter: number; dispose: () => void }
type HeldToolSurface<TTexture extends RenderPresentationTexture, TGeometry extends ThreeBufferGeometry, TBasic extends PresentationBasicMaterial<TTexture>, TLine extends PresentationMaterial, TPoints extends PresentationMaterial> =
  Omit<RenderPresentationSurface<TTexture, TGeometry, TBasic, TLine, TPoints>, 'BufferAttribute'> & {
    readonly BufferAttribute: new (array: Float32Array, itemSize: PresentationItemSize) => ThreeDynamicBufferAttribute
    readonly DataTexture: new (data: Uint8Array, width: number, height: number) => TTexture & MutableTexture
    readonly NearestFilter: number
  }
type ToolFrame = Readonly<{ view: HeldToolViewEncoded; spinRadians: number; effectiveFov: number; aspect: number }>
type ToolError = Readonly<{ kind: 'invalid-held-tool' }>
type Rectangle = Readonly<{ left: number; right: number; top: number; bottom: number; depth: number }>
type Dimensions = Readonly<{ halfWidth: number; halfHeight: number; depth: number }>
type Lens = Readonly<{ effectiveFov: number; aspect: number }>
type ItemResource = Readonly<{
  object: PresentationObject3D
  geometry: ThreeBufferGeometry
  material: PresentationMaterial
  normal: ThreeDynamicBufferAttribute
  normals: Float32Array
  position: ThreeDynamicBufferAttribute
  positions: Float32Array
}>
type MapView = Extract<HeldToolViewEncoded, { kind: 'map' }>
type Resources = { object: PresentationObject3D; item: ItemResource; mask: ItemResource; data: Uint8Array; texture: MutableTexture; mapCache: MapView | undefined; lens: Lens | undefined }

const ZERO = 0
const ONE = 1
const TWO = 2
const THREE = 3
const SIX = 6
const CHANNELS = 4
const SEGMENTS = 64
const CORNER_ANGLES = 4
const QUAD_LENGTH = SIX * THREE
const CURTAIN_LENGTH = (SEGMENTS + CORNER_ANGLES) * SIX * THREE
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

const curtainAngles = (bounds: Dimensions): number[] => {
  const corner = Math.atan2(bounds.halfHeight, bounds.halfWidth)
  const angles = Array.from({ length: SEGMENTS }, (_unused, index) => index * Math.PI * TWO / SEGMENTS)
  angles.push(corner, Math.PI - corner, Math.PI + corner, Math.PI * TWO - corner)
  angles.sort((left, right) => left - right)
  return angles
}

const curtain = (bounds: Dimensions): Float32Array => {
  const vertices: number[] = []
  const angles = curtainAngles(bounds)
  for (const [index, first] of angles.entries()) {
    const second = angles[index + ONE] ?? Math.PI * TWO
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

const makePositions = <TTexture extends RenderPresentationTexture, TGeometry extends ThreeBufferGeometry, TBasic extends PresentationBasicMaterial<TTexture>, TLine extends PresentationMaterial, TPoints extends PresentationMaterial>(
  surface: HeldToolSurface<TTexture, TGeometry, TBasic, TLine, TPoints>, length: number, geometry: ThreeBufferGeometry,
): Readonly<{
  normal: ThreeDynamicBufferAttribute
  normals: Float32Array
  position: ThreeDynamicBufferAttribute
  positions: Float32Array
}> => {
  const positions = new Float32Array(length)
  const normals = new Float32Array(length)
  const position = new surface.BufferAttribute(positions, makePresentationItemSize(THREE))
  const normal = new surface.BufferAttribute(normals, makePresentationItemSize(THREE))
  geometry.setAttribute('position', position)
  geometry.setAttribute('normal', normal)
  return { normal, normals, position, positions }
}

const makeItem = <TTexture extends RenderPresentationTexture, TGeometry extends ThreeBufferGeometry, TBasic extends PresentationBasicMaterial<TTexture>, TLine extends PresentationMaterial, TPoints extends PresentationMaterial>(
  surface: HeldToolSurface<TTexture, TGeometry, TBasic, TLine, TPoints>, texture: TTexture & MutableTexture,
): ItemResource => {
  const geometry = new surface.BufferGeometry()
  geometry.setAttribute('uv', new surface.BufferAttribute(UV, makePresentationItemSize(TWO)))
  const { normal, normals, position, positions } = makePositions(surface, QUAD_LENGTH, geometry)
  const material = new surface.MeshBasicMaterial({ color: makePresentationColor(WHITE), depthTest: false, depthWrite: false, map: texture, side: RENDER_PRESENTATION_SIDE.double, transparent: true })
  const object = new surface.Mesh(geometry, material)
  Object.assign(object, { renderOrder: ITEM_ORDER })
  return { geometry, material, normal, normals, object, position, positions }
}

const makeMask = <TTexture extends RenderPresentationTexture, TGeometry extends ThreeBufferGeometry, TBasic extends PresentationBasicMaterial<TTexture>, TLine extends PresentationMaterial, TPoints extends PresentationMaterial>(
  surface: HeldToolSurface<TTexture, TGeometry, TBasic, TLine, TPoints>,
): ItemResource => {
  const geometry = new surface.BufferGeometry()
  const { normal, normals, position, positions } = makePositions(surface, CURTAIN_LENGTH, geometry)
  const material = new surface.MeshBasicMaterial({ color: makePresentationColor(BLACK), depthTest: false, depthWrite: false, side: RENDER_PRESENTATION_SIDE.double })
  const object = new surface.Mesh(geometry, material)
  Object.assign(object, { renderOrder: MASK_ORDER })
  return { geometry, material, normal, normals, object, position, positions }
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
  return { data, item, lens: undefined, mapCache: undefined, mask, object, texture }
}

const dimensionsFor = (frame: ToolFrame): Dimensions => {
  const halfHeight = Math.tan(frame.effectiveFov * Math.PI / HALF_TURN) * -DEPTH
  return { depth: DEPTH, halfHeight, halfWidth: halfHeight * frame.aspect }
}

const writePositions = (resource: ItemResource, positions: Float32Array): void => {
  resource.positions.set(positions)
  for (let offset = 0; offset + 8 < positions.length; offset += 9) {
    const abx = (positions[offset + 3] ?? 0) - (positions[offset] ?? 0)
    const aby = (positions[offset + 4] ?? 0) - (positions[offset + 1] ?? 0)
    const abz = (positions[offset + 5] ?? 0) - (positions[offset + 2] ?? 0)
    const acx = (positions[offset + 6] ?? 0) - (positions[offset] ?? 0)
    const acy = (positions[offset + 7] ?? 0) - (positions[offset + 1] ?? 0)
    const acz = (positions[offset + 8] ?? 0) - (positions[offset + 2] ?? 0)
    const normalX = aby * acz - abz * acy
    const normalY = abz * acx - abx * acz
    const normalZ = abx * acy - aby * acx
    const magnitude = Math.hypot(normalX, normalY, normalZ)
    const normal = [normalX / magnitude, normalY / magnitude, normalZ / magnitude]
    resource.normals.set(normal, offset)
    resource.normals.set(normal, offset + 3)
    resource.normals.set(normal, offset + 6)
  }
  resource.position.needsUpdate = true
  resource.normal.needsUpdate = true
}

const updateGeometry = (resources: Resources, frame: ToolFrame): void => {
  if (resources.lens?.effectiveFov === frame.effectiveFov && resources.lens.aspect === frame.aspect) { return }
  const dimensions = dimensionsFor(frame)
  const { halfWidth, halfHeight, depth } = dimensions
  const box = { bottom: halfHeight * ITEM_BOTTOM, depth, left: halfWidth * ITEM_LEFT, right: halfWidth * ITEM_RIGHT, top: halfHeight * ITEM_TOP }
  writePositions(resources.item, quad(box))
  writePositions(resources.mask, curtain(dimensions))
  resources.lens = { aspect: frame.aspect, effectiveFov: frame.effectiveFov }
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

const samePixels = (left: ReadonlyArray<number | null>, right: ReadonlyArray<number | null>): boolean => {
  if (!Array.isArray(right) || left.length !== right.length) { return false }
  for (let index = ZERO; index < left.length; index += ONE) {
    if (left[index] !== right[index]) { return false }
  }
  return true
}

const sameMap = (cached: MapView | undefined, view: HeldToolViewEncoded): boolean => {
  if (cached === undefined || view?.kind !== 'map' || !view.map || !view.player || !view.map.center) { return false }
  return cached.map.dimension === view.map.dimension && cached.playerDimension === view.playerDimension &&
    cached.map.scale === view.map.scale && cached.map.center.x === view.map.center.x && cached.map.center.z === view.map.center.z &&
    cached.player.x === view.player.x && cached.player.z === view.player.z && samePixels(cached.map.pixels, view.map.pixels)
}

const rememberMap = (view: HeldToolViewEncoded): MapView | undefined => {
  if (view.kind !== 'map') { return undefined }
  return { ...view, map: { ...view.map, center: { ...view.map.center }, pixels: [...view.map.pixels] }, player: { ...view.player } }
}

const updatePixels = (resources: Resources, frame: ToolFrame): Result.Result<void, ToolError> => {
  if (!sameMap(resources.mapCache, frame.view) || !Number.isFinite(frame.spinRadians)) {
    const pixels = heldToolPixels(frame.view, frame.spinRadians)
    if (Result.isFailure(pixels)) { resources.mapCache = undefined; return Result.fail(pixels.failure) }
    uploadPixels(resources, pixels.success)
    resources.mapCache = rememberMap(frame.view)
  }
  return Result.succeed(undefined)
}

const updateResources = (resources: Resources, frame: ToolFrame): Result.Result<void, ToolError> => {
  clearVisibility(resources)
  const updated = updatePixels(resources, frame)
  if (Result.isFailure(updated)) { return Result.fail(updated.failure) }
  if (!validFrame(frame)) { return Result.fail({ kind: 'invalid-held-tool' }) }
  updateGeometry(resources, frame)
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
  return { dispose: () => disposeResources(resources), object: resources.object, update: (frame) => updateResources(resources, frame) }
}
