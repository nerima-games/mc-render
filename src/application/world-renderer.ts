/**
 * The renderer: the only file in this repository that touches a GPU.
 *
 * `domain/chunk-geometry.ts` is the pure half — quads to typed arrays, testable
 * in Node. This is the half that cannot be pure: it acquires a WebGL2 context,
 * owns the live `Scene`, `PerspectiveCamera` and chunk and region `Mesh` objects, and
 * makes the one `renderer.render(scene, camera)` call that `render:draw` exists
 * to place in the frame.
 *
 * It reaches `three` through `application/three-surface.ts` and never imports
 * it. Read that file's header for why; the short version is that
 * `tsconfig.build.json` still compiles this file with `lib: ["ES2024"]` and
 * `types: []`, and a `three` import would need `"DOM"` for every module in the
 * repository including the pure ones.
 *
 * ---------------------------------------------------------------------------
 * THE DIRECTION OF THE CAMERA COPY, WHICH IS THE WHOLE POINT OF THE REPOSITORY
 * ---------------------------------------------------------------------------
 *
 * `draw` takes a `MirroredCameraState` and WRITES it onto the live camera. It
 * never reads the live camera and never hands it out — `ThreeSurface` does not
 * even expose a way to read one back, which is not an accident of the seven
 * members chosen but the reason those seven are the ones chosen.
 *
 * plan.md §3.8 records the inversion this prevents as the reference's worst
 * structural bug: the reference mutates the live camera for the attack-swing
 * bob and restores it afterwards, so everything reading the camera in between
 * gets the bob pose. `domain/camera-mirror.ts` composes the offset into a
 * VALUE, and this file consumes the value. There is no window in which the live
 * camera is a source of truth about anything, because nothing can ask it.
 *
 * ---------------------------------------------------------------------------
 * Why `DrawPort` has a do-nothing default
 * ---------------------------------------------------------------------------
 *
 * Exactly the reason `UNAVAILABLE_POINTER_LOCK` does. `render:draw` is a stage
 * and stages run in Node — in `test/stage-registration.test.ts`, in
 * `apps/preview-render`, and in any consumer that composes the module to
 * inspect the frame order. "There is no GPU here" is a real state and it is the
 * common one; a stage that required a renderer would make the module
 * unregisterable outside a browser, which is the property `renderModule` was
 * built to avoid.
 *
 * `NO_DRAW_TARGET` therefore counts frames and draws nothing, and the stage
 * body is identical in both cases. What a browser host adds is a port, not a
 * branch.
 */
import {
  ANIMATION_KIND_COMPONENTS,
  COLOR_COMPONENTS,
  type ChunkGeometryBuffers,
  FLUID_DIRECTION_COMPONENTS,
  FLUID_FALLING_COMPONENTS,
  NORMAL_COMPONENTS,
  POSITION_COMPONENTS,
  TILE_INDEX_COMPONENTS,
  UV_COMPONENTS,
  combineChunkGeometry,
} from '../domain/chunk-geometry.js'
import {
  type AnimationClockInput,
  type AnimationClockInputError,
  type AnimationSeconds,
  animationTimeSeconds,
} from '../domain/animation-clock.js'
import {
  type AxisAlignedBounds,
  aabbIntersectsPreparedPerspectiveFrustum,
  boundsFromPositions,
  preparePerspectiveFrustum,
} from '../domain/frustum-culling.js'
import { Brand, Effect, Ref, Result, Schema } from 'effect'
import {
  CHUNK_SHADER_ATTRIBUTES,
  CHUNK_SHADER_UNIFORMS,
  chunkShaderSource,
} from '../domain/chunk-shader.js'
import { type ChunkUploadSnapshot, type UploadTracker, makeUploadTracker } from './chunk-upload-observation.js'
import {
  DAY_SKY_COLOR,
  DEFAULT_DIMENSION,
  DEFAULT_RENDER_ENVIRONMENT,
  type RenderEnvironmentPlan,
  planRenderEnvironment,
} from '../domain/render-environment.js'
import {
  type DeltaTimeSecs,
  type Dimension,
  ITEM_TYPES,
  type ItemType,
  type ChunkKey as KernelChunkKey,
  MonotonicTimeSecs,
  type Position,
  type RenderDistanceChunks,
  decodeChunkKey,
} from '@nerima-games/mc-kernel'
import {
  type EntityRenderIdentifier,
  EntityRenderIdentifierSchema,
  type EntityRenderLightLevel,
  EntityRenderLightLevelSchema,
  type EntityRenderPitchRadians,
  EntityRenderPitchRadiansSchema,
  type EntityRenderYawRadians,
  EntityRenderYawRadiansSchema,
  sampleEntityRenderFrame,
} from '../domain/entity-render-input.js'
import {
  type EntityVisualPartPlan,
  type EntityVisualPlan,
  planEntityVisual,
} from './entity-visual-plan.js'
import { type FovScaleEncoded, FovScaleSchema } from '../domain/held-tool-view.js'
import {
  type MobAnimationInput,
  MobAnimationInputSchema,
} from '../domain/mob-visual.js'
import {
  type ParticlePool,
  type ParticlePoolInputError,
  type ParticlePoolOptions,
  advanceParticles,
  makeParticlePool,
} from '../domain/particle-pool.js'
import { type ParticleSystem, makeParticleSystem } from './particle-system.js'
import {
  THREE_DOUBLE_SIDE,
  type ThreeBufferGeometry,
  type ThreeCamera,
  type ThreeDynamicBufferAttribute,
  type ThreeEuler,
  type ThreeInstancedBufferGeometry,
  type ThreeInstancedSurface,
  type ThreeMaterial,
  type ThreeMaterialSide,
  type ThreeMaterialTexture,
  type ThreeMesh,
  type ThreeObject3D,
  type ThreePerspectiveCamera,
  type ThreeScene,
  type ThreeShaderSurface,
  type ThreeSurface,
  type ThreeTexture,
  type ThreeUniform,
  type ThreeVector3,
  type ThreeWebGLRenderer,
} from './three-surface.js'
import { WATER_MATERIAL_SPEC, WATER_WRITES_DEPTH } from '../domain/water-surface.js'
import { type WeatherFrameOptions, decodeWeatherFrameOptions } from '../domain/weather-rendering.js'
import { type WeatherRenderer, makeWeatherRenderer } from './weather-renderer.js'
import {
  type WitherSkullVisualInput,
  WitherSkullVisualInputSchema,
  type WitherVisualStateInput,
  WitherVisualStateInputSchema,
} from '../domain/wither-visual.js'
import {
  applyWaterFrameUniforms,
  makeTranslucentChunkMaterial,
} from './world-renderer-materials.js'
import { CHUNK_HEIGHT } from '@nerima-games/mc-worldgen'
import { CHUNK_SIZE } from '@nerima-games/mc-meshing'
import { type EntityModelResolutionIssue } from '../domain/entity-model-catalog.js'
import type { EntityTextureResolutionIssue } from '../domain/entity-model-textures.js'
import type { MirroredCameraState } from '../domain/camera-mirror.js'
import type { PostProcessingStep } from '../domain/post-processing.js'
import type { TileUvBounds } from '../domain/texture-atlas.js'
import { makeThreeWeatherPrecipitation } from './three-weather-runtime.js'
import { triangleNormals } from './triangle-normal.js'
import { waterShaderSource } from '../domain/water-shader.js'
// oxlint-disable-next-line sort-imports
import { requiresForceSinglePass } from '../domain/material-policy.js'

export type ChunkKey = KernelChunkKey

/**
 * Vertical field of view, in degrees.
 *
 * TRANSCRIBED from ts-minecraft
 * `packages/app/application/main/session-bootstrap-scene.ts:47` (`fov: 75`),
 * which is also the default of its settings service
 * (`packages/game/application/settings-service.ts:27`) and the centre of the
 * range its schema permits, 30-110
 * (`packages/game/application/settings.schema.ts:53`).
 *
 * It is a CONSTANT here and a setting there, and that is a statement about what
 * is missing rather than a decision: FOV belongs to the settings service, which
 * is mc-sim's, and mc-sim is not published. When it is, this becomes the
 * fallback for a value read from it.
 */
export const CAMERA_FOV_DEGREES = 75

/**
 * Near plane.
 *
 * TRANSCRIBED from `session-bootstrap-scene.ts:49` (`near: 0.1`).
 * TRANSCRIBED, NOT JUSTIFIED: nothing in this repository has established what
 * the near plane should be, and 0.1 world units is one tenth of a block. The
 * measurement that would justify it is the closest a first-person camera can
 * legally get to a block face, which is a collision-hull question and therefore
 * mc-physics'.
 */
export const CAMERA_NEAR_PLANE = 0.1

/**
 * Far plane.
 *
 * The reference computes this rather than fixing it —
 * `session-bootstrap-scene.ts:50`:
 *
 *   far: Math.max(initialSettings.renderDistance * CHUNK_SIZE * 1.5 + CHUNK_HEIGHT, 300)
 *
 * and 300 is the FLOOR of that expression, not the value it usually takes.
 * Without a host render-distance input this repository still uses that floor.
 * When the host supplies the mc-sim-owned setting, the computation uses the
 * published kernel setting type and the chunk dimensions from mc-meshing and
 * mc-worldgen instead of mirroring their values.
 */
export const CAMERA_FAR_PLANE = 300
const RENDER_DISTANCE_FAR_PLANE_MULTIPLIER = 1.5

export type RenderDistanceCullingError = {
  readonly _tag: 'RenderDistanceCullingError'
  readonly reason: 'invalid-camera-position' | 'invalid-chunk-key'
}

export const RenderDistanceCullingErrorSchema: Schema.Codec<RenderDistanceCullingError> = Schema.Struct({
  _tag: Schema.Literal('RenderDistanceCullingError'),
  reason: Schema.Literals(['invalid-camera-position', 'invalid-chunk-key']),
})

/** Whether a canonical chunk key lies inside the host setting's square radius. */
export const chunkWithinRenderDistance = (
  key: ChunkKey,
  cameraPosition: Position,
  renderDistance: RenderDistanceChunks,
): Result.Result<boolean, RenderDistanceCullingError> => {
  const cameraChunkX = Math.floor(cameraPosition.x / CHUNK_SIZE)
  const cameraChunkZ = Math.floor(cameraPosition.z / CHUNK_SIZE)
  if (!Number.isSafeInteger(cameraChunkX) || !Number.isSafeInteger(cameraChunkZ)) {
    return Result.fail({ _tag: 'RenderDistanceCullingError', reason: 'invalid-camera-position' })
  }
  const coord = decodeChunkKey(key)
  if (coord === undefined) {
    return Result.fail({ _tag: 'RenderDistanceCullingError', reason: 'invalid-chunk-key' })
  }
  return Result.succeed(
    Math.max(Math.abs(coord.cx - cameraChunkX), Math.abs(coord.cz - cameraChunkZ)) <= renderDistance,
  )
}

const distanceVisibility = (
  key: ChunkKey,
  cameraPosition: Position,
  renderDistance: RenderDistanceChunks | undefined,
): Result.Result<boolean, RenderDistanceCullingError> => {
  if (renderDistance === undefined) {
    return Result.succeed(true)
  }
  return chunkWithinRenderDistance(key, cameraPosition, renderDistance)
}

/** The fewest weather particles a capacity is ever clamped down to: none. */
/** The weather particle capacity used when a host does not specify one. */
const DEFAULT_WEATHER_CAPACITY = 96

/** No frames have been submitted to the GPU yet. */
const INITIAL_FRAMES_RENDERED = 0

/** `BufferAttribute`'s item size for an index buffer: one index per slot. */
const INDEX_ITEM_SIZE = 1
const INDICES_PER_TRANSPARENT_FACE = 6
const TRANSPARENT_FACE_VERTEX_COUNT = 4
const FIRST_FACE_INDEX = 0
const SECOND_FACE_INDEX = 1
const THIRD_FACE_INDEX = 2
const FOURTH_FACE_INDEX = 5
const FIRST_COMPONENT_INDEX = 0
const POSITION_X_COMPONENT = 0
const POSITION_Y_COMPONENT = 1
const POSITION_Z_COMPONENT = 2
const DEPTH_TIE = 0
const INDEX_STEP = 1

/** No chunk updates: `setChunks` has nothing to do. */
const EMPTY_UPDATE_COUNT = 0
const EMPTY_INDEX_COUNT = 0

/**
 * What the frame is cleared to.
 *
 * TRANSCRIBED from ts-minecraft
 * `packages/app/application/main.config.ts:14`
 * (`export const SKY_COLOR_DAY = 0x87ceeb  // sky blue`). The reference drives
 * the clear colour from its day/night cycle
 * (`packages/app/application/frame/stages/lighting-stage.ts:23`,
 * `lights.renderer.setClearColor(lights.skyCurrent)`), interpolating between
 * this and `SKY_COLOR_NIGHT = 0x232a45`. There is no day/night cycle here and
 * no owner for one, so the day value is fixed.
 *
 * It is not a neutral choice and should not be made one. A canvas cleared to
 * black is indistinguishable from a canvas that failed to draw; a canvas
 * cleared to sky blue says the context was acquired and the frame ran.
 */
export const SKY_CLEAR_COLOR: number = DAY_SKY_COLOR

/** Opacity of the clear. Fully opaque: there is nothing behind the world. */
export const SKY_CLEAR_ALPHA = 1

/**
 * The one thing `render:draw` needs from a platform.
 *
 * Same shape and same discipline as `PointerLockPort` in
 * `application/input-service.ts`: an Effect-valued record, so that the stage
 * body is a `yield*` in both the real and the absent case and no stage ever
 * asks "is there a renderer".
 */
export type DrawPort = {
  /** Draw one frame from the mirrored pose. Never reads the live camera. */
  readonly draw: (camera: MirroredCameraState) => Effect.Effect<void, unknown>
  /** Tell the renderer the drawing surface changed size. */
  readonly resize: (width: number, height: number) => Effect.Effect<void>
  /** Select the immutable post-FX plan used by the next draw. */
  readonly setPostProcessingChain: (chain: ReadonlyArray<PostProcessingStep>) => Effect.Effect<void>
}

const DEFAULT_FOV_SCALE = 1
const MIN_EFFECTIVE_FOV = 0
const MAX_EFFECTIVE_FOV = 180
type FovError = Readonly<{ kind: 'invalid-fov' | 'fov-unavailable'; value: number }>
const missingFov = (scale: number, effectiveFov: number): Result.Result<number, FovError> => {
  if (scale === DEFAULT_FOV_SCALE) { return Result.succeed(effectiveFov) }
  return Result.fail({ kind: 'fov-unavailable', value: effectiveFov })
}
const applyFovScale = (camera: ThreePerspectiveCamera, baseFov: number, scale: number): Result.Result<number, FovError> => {
  const effectiveFov = baseFov * scale
  if (!Number.isFinite(effectiveFov) || effectiveFov <= MIN_EFFECTIVE_FOV || effectiveFov >= MAX_EFFECTIVE_FOV) {
    return Result.fail({ kind: 'invalid-fov', value: effectiveFov })
  }
  if (!Reflect.has(camera, 'fov')) {
    return missingFov(scale, effectiveFov)
  }
  if (Reflect.get(camera, 'fov') !== effectiveFov) {
    Object.assign(camera, { fov: effectiveFov })
    camera.updateProjectionMatrix()
  }
  return Result.succeed(effectiveFov)
}
const applyValidatedFovScale = (camera: ThreePerspectiveCamera, baseFov: number, scale: number): Result.Result<number, FovError> => {
  const decoded = Schema.decodeUnknownResult(FovScaleSchema)(scale)
  if (Result.isFailure(decoded)) { return Result.fail({ kind: 'invalid-fov', value: scale }) }
  return applyFovScale(camera, baseFov, decoded.success)
}

/**
 * "This platform has no GPU." The default, and true in Node and in every
 * preview that has not wired a canvas.
 *
 * Deliberately NOT a fake that pretends to draw. It is the honest absence, in
 * the same sense `UNAVAILABLE_POINTER_LOCK` is: a stage that runs against this
 * has genuinely not drawn, and nothing downstream is told otherwise.
 */
export const NO_DRAW_TARGET: DrawPort = {
  draw: () => Effect.void,
  resize: () => Effect.void,
  setPostProcessingChain: () => Effect.void,
}

/**
 * Full daylight: the value `uSunIntensity` takes when nothing drives it.
 *
 * 1 and not 0, which is the difference between "no day/night cycle exists" and
 * "it is midnight". `SKY_CLEAR_COLOR` above already records the cycle as unowned
 * and takes its day value for the same reason; a sky-blue background over a
 * world lit at 0 would be a contradiction visible on the first frame.
 */
export const FULL_SUN_INTENSITY = 1
const CHUNK_ALPHA_TEST_UNIFORM = 'uAlphaTest'
const CHUNK_CUTOUT_ALPHA_TEST = 0.1
const CHUNK_ALPHA_TEST_DISABLED = 0
const INITIAL_CHUNK_TIME_SECS = 0

type ChunkMaterialVariant = 'opaque' | 'cutout' | 'transparent'

const chunkAlphaTestFor = (variant: ChunkMaterialVariant): number => {
  if (variant === 'cutout') {
    return CHUNK_CUTOUT_ALPHA_TEST
  }
  return CHUNK_ALPHA_TEST_DISABLED
}

/**
 * The material for the textured, packed-light path.
 *
 * Takes the atlas texture AS A VALUE rather than loading one, which is what
 * keeps this function in the same Node-testable half as everything else here.
 * `TextureLoader` needs the DOM; `application/dom-surface.ts` is where that
 * belongs, and a host passes the result across. The type is `unknown` because
 * this file never reads the texture — it hands it to three, and enumerating
 * three's texture type would be a mirror maintained for no check (the same
 * argument `ThreeUniform.value` makes).
 *
 * THE UNIFORM RECORD IS RETURNED, not just the material, because the boxes are
 * the point: a host that wants a day/night cycle writes
 * `uniforms.uSunIntensity.value = 0.3` and every chunk sharing this material
 * follows on the next frame with no recompile. See `ThreeUniform`'s header.
 */
export type ChunkShaderMaterial<TShaderMaterial extends ThreeMaterial> = {
  readonly material: TShaderMaterial
  readonly uniforms: Record<string, ThreeUniform>
}

const applyChunkShaderTime = (
  chunkMaterials: ReadonlyArray<ChunkShaderMaterial<ThreeMaterial>>,
  animationSecs: number,
): void => {
  for (const chunkMaterial of chunkMaterials) {
    const time = chunkMaterial.uniforms[CHUNK_SHADER_UNIFORMS.time]
    if (time) {time.value = animationSecs}
  }
}

/** Update the shared shader's stable uniform boxes without rebuilding it. */
export const applyChunkShaderEnvironment = (
  uniforms: Record<string, ThreeUniform>,
  environment: RenderEnvironmentPlan,
): void => {
  const values: Readonly<Record<string, unknown>> = {
    [CHUNK_SHADER_UNIFORMS.sunIntensity]: environment.sunIntensity,
    [CHUNK_SHADER_UNIFORMS.fogColor]: [...environment.fogColor],
    [CHUNK_SHADER_UNIFORMS.fogNear]: environment.fogNear,
    [CHUNK_SHADER_UNIFORMS.fogFar]: environment.fogFar,
  }
  for (const [name, value] of Object.entries(values)) {
    const uniform = uniforms[name]
    if (uniform) {uniform.value = value}
  }
}

/**
 * Build the shader material and its uniform boxes.
 *
 * The GLSL comes from `domain/chunk-shader.ts`, which generates it from the
 * lighting constants — see that file's header on why the coefficients are
 * interpolated rather than typed. Nothing here restates a formula.
 */
const makeChunkShaderMaterialVariant = <
  TCanvas,
  TGeometry extends ThreeBufferGeometry,
  TMaterial extends ThreeMaterial,
  TShaderMaterial extends ThreeMaterial,
>(
  three: ThreeShaderSurface<TCanvas, TGeometry, TMaterial, TShaderMaterial>,
  atlasTexture: unknown,
  sunIntensity: number,
  variant: ChunkMaterialVariant,
): ChunkShaderMaterial<TShaderMaterial> => {
  const source = chunkShaderSource()
  const defaultEnvironment = DEFAULT_RENDER_ENVIRONMENT
  const alphaTest = chunkAlphaTestFor(variant)
  const uniforms: Record<string, ThreeUniform> = {
    [CHUNK_SHADER_UNIFORMS.atlas]: { value: atlasTexture },
    [CHUNK_SHADER_UNIFORMS.time]: { value: INITIAL_CHUNK_TIME_SECS },
    [CHUNK_ALPHA_TEST_UNIFORM]: { value: alphaTest },
    [CHUNK_SHADER_UNIFORMS.sunIntensity]: { value: sunIntensity },
    [CHUNK_SHADER_UNIFORMS.fogColor]: { value: [...defaultEnvironment.fogColor] },
    [CHUNK_SHADER_UNIFORMS.fogNear]: { value: defaultEnvironment.fogNear },
    [CHUNK_SHADER_UNIFORMS.fogFar]: { value: defaultEnvironment.fogFar },
  }
  return {
    material: new three.ShaderMaterial({
      alphaTest,
      depthWrite: variant !== 'transparent',
      fragmentShader: source.fragmentShader,
      transparent: variant === 'transparent',
      uniforms,
      // Required `true` by the parameter type, not defaulted here. See
      // `ThreeShaderMaterialParameters`: without it three does not define the
      // `color` attribute and the shader fails to link in the browser only.
      vertexColors: true,
      vertexShader: source.vertexShader,
    }),
    uniforms,
  }
}

export const makeChunkShaderMaterial = <
  TCanvas,
  TGeometry extends ThreeBufferGeometry,
  TMaterial extends ThreeMaterial,
  TShaderMaterial extends ThreeMaterial,
>(
  three: ThreeShaderSurface<TCanvas, TGeometry, TMaterial, TShaderMaterial>,
  atlasTexture: unknown,
  sunIntensity: number = FULL_SUN_INTENSITY,
): ChunkShaderMaterial<TShaderMaterial> =>
  makeChunkShaderMaterialVariant(three, atlasTexture, sunIntensity, 'opaque')

/**
 * "Nothing has drawn into the refraction target yet."
 *
 * A FLOAT AND NOT A BOOL, because GLSL ES 1.00 uniforms are floats and the
 * fragment stage uses this as a `mix` weight rather than as a branch — see
 * `domain/water-shader.ts`. 0 means the tint alone; 1 means the sampled
 * refraction is real.
 *
 * The default is 0 for the same reason `NO_DRAW_TARGET` is the default
 * `DrawPort`: "there is no refraction here" is a true state and the common one,
 * and a shader that sampled an unfilled target would mirror uninitialised
 * memory — which looks like a driver fault rather than a missing pass.
 */
export const REFRACTION_UNAVAILABLE = 0

/**
 * The origin, as a `vec3` uniform's initial value.
 *
 * AN ARRAY AND NOT `null`, AND THAT DISTINCTION WAS A REAL DEFECT — the first
 * cut of `makeWaterMaterial` initialised `uCameraPosition` to `null`, on the
 * reasoning that "no camera has been supplied yet" is the honest state and that
 * `uRefractionMap: null` is fine for a sampler.
 *
 * It is not fine for a vector. three uploads a `vec3` by reading `.x` off the
 * value, so a null threw `TypeError: Cannot read properties of null (reading
 * 'x')` on the first render — and NOTHING IN THIS REPOSITORY COULD HAVE SEEN
 * IT. Every Node test passed: the material was constructed, the uniform record
 * had the right six keys, and the GLSL declared the right six names. The upload
 * is three's, it happens on a real driver, and the only check in this
 * organisation that runs one is mc-compose's `apps/shader-probe`, which caught
 * this on its first execution.
 *
 * A plain array rather than a `Vector3` because this repository cannot
 * construct one — `application/three-surface.ts` names no vector constructor,
 * and three accepts either (`setValueV3f` branches on `v.x === undefined` and
 * falls back to `uniform3fv`).
 */
/** Each component of the zero vector `UNIFORM_ORIGIN` starts from. */
const ORIGIN_COMPONENT = 0

export const UNIFORM_ORIGIN: ReadonlyArray<number> = [ORIGIN_COMPONENT, ORIGIN_COMPONENT, ORIGIN_COMPONENT]

/**
 * The water material, and the boxes a host writes into every frame.
 *
 * `PER_FRAME_WATER_UNIFORMS` in `domain/water-surface.ts` records WHICH of them
 * change per frame — `uTime`, `uCameraPosition`, `uSunIntensity` — and that
 * split is a performance contract invisible in the shader. This function hands
 * back the whole record rather than the three, because a host also has to
 * rebind `uResolution` on resize and `uRefractionMap` once; naming only the
 * per-frame three here would make the other two look optional.
 */
export const makeWaterMaterial = <
  TCanvas,
  TGeometry extends ThreeBufferGeometry,
  TMaterial extends ThreeMaterial,
  TShaderMaterial extends ThreeMaterial,
>(
  three: ThreeShaderSurface<TCanvas, TGeometry, TMaterial, TShaderMaterial>,
  viewport: Viewport,
  sunIntensity: number = FULL_SUN_INTENSITY,
): ChunkShaderMaterial<TShaderMaterial> => {
  const source = waterShaderSource()
  const uniforms: Record<string, ThreeUniform> = {
    /* NOT `null`. See `UNIFORM_ORIGIN` — a null here is a TypeError inside
       three's uniform upload, on a real driver, and on no test in Node. */
    uCameraPosition: { value: [...UNIFORM_ORIGIN] },
    uRefractionMap: { value: null },
    uRefractionValid: { value: REFRACTION_UNAVAILABLE },
    uResolution: { value: [viewport.width, viewport.height] },
    uSunIntensity: { value: sunIntensity },
    uTime: { value: ORIGIN_COMPONENT },
  }
  return {
    material: new three.ShaderMaterial({
      depthWrite: WATER_WRITES_DEPTH,
      forceSinglePass: requiresForceSinglePass(WATER_MATERIAL_SPEC),
      fragmentShader: source.fragmentShader,
      transparent: WATER_MATERIAL_SPEC.transparent,
      uniforms,
      vertexColors: true,
      vertexShader: source.vertexShader,
    }),
    uniforms,
  }
}

/** One chunk replacement in an atomic renderer registry update. */
export type ChunkGeometryUpdate = {
  readonly key: ChunkKey
  readonly buffers: ChunkGeometryBuffers
  readonly cutoutBuffers?: ChunkGeometryBuffers
  readonly transparentSolidBuffers?: ChunkGeometryBuffers
  readonly waterBuffers?: ChunkGeometryBuffers
}

type ChunkLayerBuffers = ChunkGeometryBuffers & { readonly waterSurfaceFlags?: Float32Array }

type Region<TGeometry> = { keys: Map<ChunkKey, number>; mask: number; layers: Array<RenderedChunkLayer<TGeometry>> }

/** A chunk's live layer meshes, disposable geometries, and the bounds culling reads. */
type ChunkEntry<TGeometry> = {
  readonly layers: ReadonlyArray<RenderedChunkLayer<TGeometry>>
  readonly meshes: ReadonlyArray<ThreeMesh>
  readonly geometries: ReadonlyArray<TGeometry>
  readonly bounds: AxisAlignedBounds | undefined
  readonly transparentMesh: ThreeMesh | undefined
  readonly transparentSort: TransparentSortState | undefined
  readonly update: ChunkGeometryUpdate
  readonly regionKey: string | undefined
  readonly region: Region<TGeometry> | undefined
}

const REGION_WIDTH = 2
const REGION_FIRST_BIT = 1
const MAX_INDEXABLE_VERTICES = 0x100000000

const regionLocation = (key: ChunkKey): { bit: number; key: string } | undefined => {
  const coord = decodeChunkKey(key)
  if (coord === undefined) {
    return undefined
  }
  const x = Math.floor(coord.cx / REGION_WIDTH)
  const z = Math.floor(coord.cz / REGION_WIDTH)
  return {
    bit: REGION_FIRST_BIT << ((coord.cx - x * REGION_WIDTH) + REGION_WIDTH * (coord.cz - z * REGION_WIDTH)),
    key: `${x},${z}`,
  }
}

const uploadPart = <TGeometry>(layer: RenderedChunkLayer<TGeometry>) => ({
  state: layer.upload?.state() ?? 'unobservable',
  visible: layer.mesh.visible,
})

const regionUploadParts = <TGeometry>(entry: ChunkEntry<TGeometry>, source: ChunkGeometryBuffers | undefined) => {
  const { region } = entry
  if (source === undefined || source.indexCount === EMPTY_INDEX_COUNT || region === undefined) { return [] }
  const bit = region.keys.get(entry.update.key)
  if (bit === undefined || (region.mask & bit) === EMPTY_INDEX_COUNT) {
    return [{ state: 'meshed' as const, visible: false }]
  }
  const layers = region.layers.filter((layer) => layer.sources?.includes(source))
  if (layers.length === EMPTY_INDEX_COUNT) { return [{ state: 'meshed' as const, visible: false }] }
  return layers.map(uploadPart)
}

const chunkUploadSnapshot = <TGeometry>(entry: ChunkEntry<TGeometry> | undefined): ChunkUploadSnapshot | undefined => {
  if (entry === undefined) { return undefined }
  return {
    parts: [
      ...entry.layers.map(uploadPart),
      ...regionUploadParts(entry, entry.update.buffers),
      ...regionUploadParts(entry, entry.update.cutoutBuffers),
    ],
  }
}

type TransparentSortCamera = {
  readonly pitch: number
  readonly yaw: number
}

type TransparentCameraForward = { readonly x: number; readonly y: number; readonly z: number }
type TransparentFaceVertices = { readonly first: number; readonly fourth: number; readonly second: number; readonly third: number }
type TransparentFaceCenter = { readonly x: number; readonly y: number; readonly z: number }

type TransparentSortState = {
  readonly upload: UploadTracker | undefined
  readonly positionsView: DataView
  readonly sourceIndicesView: DataView
  readonly sortedIndices: Uint32Array
  readonly sortedIndicesView: DataView
  readonly faceDepths: Float32Array
  readonly faceDepthsView: DataView
  readonly faceOrder: Uint32Array
  readonly faceOrderView: DataView
  readonly indexAttribute: ThreeDynamicBufferAttribute
  lastCamera: TransparentSortCamera | undefined
}

type ChunkLayerDefinition<TMaterial> = {
  readonly buffers: ChunkLayerBuffers | undefined
  readonly material: TMaterial
  readonly sortTransparent: boolean
}

type RenderedChunkLayer<TGeometry> = {
  readonly upload: UploadTracker | undefined
  readonly sources?: ReadonlyArray<ChunkGeometryBuffers>
  readonly bounds: AxisAlignedBounds | undefined
  readonly geometry: TGeometry
  readonly mesh: ThreeMesh
  readonly transparentSort: TransparentSortState | undefined
}

const createTransparentSortState = (
  buffers: ChunkGeometryBuffers,
  shouldSort: boolean,
  upload: UploadTracker | undefined,
  createIndexAttribute: (indices: Uint32Array) => ThreeDynamicBufferAttribute,
): TransparentSortState | undefined => {
  if (!shouldSort) {
    return undefined
  }
  const sortedIndices = new Uint32Array(buffers.indices)
  const faceCount = buffers.indexCount / INDICES_PER_TRANSPARENT_FACE
  const faceDepths = new Float32Array(faceCount)
  const faceOrder = new Uint32Array(faceCount)
  return {
    faceDepths,
    faceDepthsView: new DataView(faceDepths.buffer, faceDepths.byteOffset, faceDepths.byteLength),
    faceOrder,
    faceOrderView: new DataView(faceOrder.buffer, faceOrder.byteOffset, faceOrder.byteLength),
    indexAttribute: createIndexAttribute(sortedIndices),
    lastCamera: undefined,
    positionsView: new DataView(
      buffers.positions.buffer,
      buffers.positions.byteOffset,
      buffers.positions.byteLength,
    ),
    sortedIndices,
    sortedIndicesView: new DataView(
      sortedIndices.buffer,
      sortedIndices.byteOffset,
      sortedIndices.byteLength,
    ),
    sourceIndicesView: new DataView(
      buffers.indices.buffer,
      buffers.indices.byteOffset,
      buffers.indices.byteLength,
    ),
    upload,
  }
}

const EMPTY_TRANSPARENT_INDEX_COUNT = 0
const EMPTY_TRANSPARENT_PART_COUNT = 0
const EMPTY_TRANSPARENT_VERTEX_COUNT = 0
const WATER_SURFACE_FLAG = 1
const WATER_SURFACE_COMPONENTS = 1

const combineTransparentLayers = (
  transparentSolidBuffers: ChunkGeometryBuffers | undefined,
  waterBuffers: ChunkGeometryBuffers | undefined,
): ChunkLayerBuffers | undefined => {
  const parts = [transparentSolidBuffers, waterBuffers].filter(
    (buffers): buffers is ChunkGeometryBuffers =>
      buffers !== undefined && buffers.indexCount !== EMPTY_TRANSPARENT_INDEX_COUNT,
  )
  if (parts.length === EMPTY_TRANSPARENT_PART_COUNT) {
    return undefined
  }

  const combined = combineChunkGeometry(...parts)
  const waterSurfaceFlags = new Float32Array(combined.vertexCount)
  const firstWaterVertex = transparentSolidBuffers?.vertexCount ?? EMPTY_TRANSPARENT_VERTEX_COUNT
  const waterEndVertex = firstWaterVertex + (waterBuffers?.vertexCount ?? EMPTY_TRANSPARENT_VERTEX_COUNT)
  waterSurfaceFlags.fill(WATER_SURFACE_FLAG, firstWaterVertex, waterEndVertex)
  return { ...combined, waterSurfaceFlags }
}

const addChunkMesh = <TGeometry extends ThreeBufferGeometry, TMaterial extends ThreeMaterial>(
  geometry: TGeometry,
  material: TMaterial,
  positions: Float32Array,
  createMesh: (geometry: TGeometry, material: TMaterial) => ThreeMesh,
  scene: ThreeScene,
): { readonly bounds: AxisAlignedBounds | undefined; readonly mesh: ThreeMesh } => {
  const mesh = createMesh(geometry, material)
  const bounds = boundsFromPositions(positions)
  mesh.frustumCulled = false
  mesh.visible = Boolean(bounds)
  scene.add(mesh)
  return { bounds, mesh }
}

const sortStateForBounds = (
  state: TransparentSortState | undefined,
  bounds: AxisAlignedBounds | undefined,
): TransparentSortState | undefined => {
  if (bounds === undefined) {
    return undefined
  }
  return state
}

const averageFaceCoordinate = (
  positions: DataView,
  vertices: TransparentFaceVertices,
  component: number,
): number => {
  const firstOffset = vertices.first * POSITION_COMPONENTS + component
  const secondOffset = vertices.second * POSITION_COMPONENTS + component
  const thirdOffset = vertices.third * POSITION_COMPONENTS + component
  const fourthOffset = vertices.fourth * POSITION_COMPONENTS + component
  return (
    positions.getFloat32(firstOffset * Float32Array.BYTES_PER_ELEMENT, true) +
    positions.getFloat32(secondOffset * Float32Array.BYTES_PER_ELEMENT, true) +
    positions.getFloat32(thirdOffset * Float32Array.BYTES_PER_ELEMENT, true) +
    positions.getFloat32(fourthOffset * Float32Array.BYTES_PER_ELEMENT, true)
  ) / TRANSPARENT_FACE_VERTEX_COUNT
}

const verticesOfTransparentFace = (state: TransparentSortState, face: number): TransparentFaceVertices => {
  const indexOffset = face * INDICES_PER_TRANSPARENT_FACE
  const byteOffset = indexOffset * Uint32Array.BYTES_PER_ELEMENT
  return {
    first: state.sourceIndicesView.getUint32(byteOffset + FIRST_FACE_INDEX * Uint32Array.BYTES_PER_ELEMENT, true),
    fourth: state.sourceIndicesView.getUint32(byteOffset + FOURTH_FACE_INDEX * Uint32Array.BYTES_PER_ELEMENT, true),
    second: state.sourceIndicesView.getUint32(byteOffset + SECOND_FACE_INDEX * Uint32Array.BYTES_PER_ELEMENT, true),
    third: state.sourceIndicesView.getUint32(byteOffset + THIRD_FACE_INDEX * Uint32Array.BYTES_PER_ELEMENT, true),
  }
}

const transparentFaceCenter = (state: TransparentSortState, face: number): TransparentFaceCenter => {
  const vertices = verticesOfTransparentFace(state, face)
  return {
    x: averageFaceCoordinate(state.positionsView, vertices, POSITION_X_COMPONENT),
    y: averageFaceCoordinate(state.positionsView, vertices, POSITION_Y_COMPONENT),
    z: averageFaceCoordinate(state.positionsView, vertices, POSITION_Z_COMPONENT),
  }
}

const transparentCameraForward = (camera: TransparentSortCamera): TransparentCameraForward => {
  const cosPitch = Math.cos(camera.pitch)
  return {
    x: -Math.sin(camera.yaw) * cosPitch,
    y: Math.sin(camera.pitch),
    z: -Math.cos(camera.yaw) * cosPitch,
  }
}

const transparentFaceDepth = (
  center: TransparentFaceCenter,
  forward: TransparentCameraForward,
): number =>
  center.x * forward.x + center.y * forward.y + center.z * forward.z

const captureTransparentSortCamera = (camera: MirroredCameraState): TransparentSortCamera => ({
  pitch: camera.rotation.x,
  yaw: camera.rotation.y,
})

const sameTransparentSortCamera = (
  previous: TransparentSortCamera | undefined,
  current: MirroredCameraState,
): boolean => previous !== undefined &&
  previous.pitch === current.rotation.x &&
  previous.yaw === current.rotation.y

const writeTransparentFaceDepths = (
  state: TransparentSortState,
  forward: TransparentCameraForward,
): void => {
  for (let face = 0; face < state.faceOrder.length; face += INDEX_STEP) {
    state.faceDepths[face] = transparentFaceDepth(transparentFaceCenter(state, face), forward)
    state.faceOrder[face] = face
  }
}

const compareTransparentFaces = (state: TransparentSortState, leftFace: number, rightFace: number): number => {
  const rightDepth = state.faceDepthsView.getFloat32(rightFace * Float32Array.BYTES_PER_ELEMENT, true)
  const leftDepth = state.faceDepthsView.getFloat32(leftFace * Float32Array.BYTES_PER_ELEMENT, true)
  const depthDifference = rightDepth - leftDepth
  if (depthDifference === DEPTH_TIE) {
    return leftFace - rightFace
  }
  return depthDifference
}

const copyTransparentIndex = (
  state: TransparentSortState,
  sourceOffset: number,
  sortedOffset: number,
  triangleIndex: number,
): boolean => {
  const sourceSlot = (sourceOffset + triangleIndex) * Uint32Array.BYTES_PER_ELEMENT
  const sortedSlot = (sortedOffset + triangleIndex) * Uint32Array.BYTES_PER_ELEMENT
  const sourceIndex = state.sourceIndicesView.getUint32(sourceSlot, true)
  const orderChanged = state.sortedIndicesView.getUint32(sortedSlot, true) !== sourceIndex
  state.sortedIndices[sortedOffset + triangleIndex] = sourceIndex
  return orderChanged
}

const copyTransparentFaceIndices = (state: TransparentSortState, sortedFace: number): boolean => {
  const faceOrderOffset = sortedFace * Uint32Array.BYTES_PER_ELEMENT
  const sourceFace = state.faceOrderView.getUint32(faceOrderOffset, true)
  const sourceOffset = sourceFace * INDICES_PER_TRANSPARENT_FACE
  const sortedOffset = sortedFace * INDICES_PER_TRANSPARENT_FACE
  let orderChanged = false
  for (let triangleIndex = 0; triangleIndex < INDICES_PER_TRANSPARENT_FACE; triangleIndex += INDEX_STEP) {
    orderChanged = copyTransparentIndex(state, sourceOffset, sortedOffset, triangleIndex) || orderChanged
  }
  return orderChanged
}

const writeSortedTransparentIndices = (state: TransparentSortState): void => {
  let orderChanged = false
  for (let sortedFace = 0; sortedFace < state.faceOrder.length; sortedFace += INDEX_STEP) {
    orderChanged = copyTransparentFaceIndices(state, sortedFace) || orderChanged
  }
  if (orderChanged) {
    state.upload?.invalidate(state.indexAttribute)
    state.indexAttribute.needsUpdate = true
  }
}

// Face-centre painter ordering is exact for separated quads. Intersecting faces can require cyclic per-pixel order, which a single index list cannot represent.
const updateTransparentIndexOrder = (state: TransparentSortState, mirrored: MirroredCameraState): void => {
  if (sameTransparentSortCamera(state.lastCamera, mirrored)) {
    return
  }
  const camera = captureTransparentSortCamera(mirrored)
  state.lastCamera = camera
  writeTransparentFaceDepths(state, transparentCameraForward(camera))
  state.faceOrder.sort((leftFace, rightFace) => compareTransparentFaces(state, leftFace, rightFace))
  writeSortedTransparentIndices(state)
}

/** Coarse render policy without importing simulation entity classes. */
export type EntityRenderCategory = 'hostile' | 'passive' | 'item'

/** The renderer-owned entity projection consumed by compose. */
export type RenderEntity = {
  readonly id: EntityRenderIdentifier
  readonly kind: string
  readonly dimension?: Dimension
  /** Stable item identity for generic dropped-item entities. */
  readonly itemId?: ItemType
  readonly feetPosition: {
    readonly x: number
    readonly y: number
    readonly z: number
  }
  readonly category?: EntityRenderCategory
  /** Strict frame input, in radians. Older callers may continue to use `facingRadians`. */
  readonly bodyYawRadians?: EntityRenderYawRadians
  readonly headYawRadians?: EntityRenderYawRadians
  readonly pitchRadians?: EntityRenderPitchRadians
  /** Separate block and sky light levels at the entity's position. */
  readonly blockLight?: EntityRenderLightLevel
  readonly skyLight?: EntityRenderLightLevel
  /** Horizontal world-space orientation, in radians. */
  readonly facingRadians?: number
  /** Pure animation input used to derive part transforms deterministically. */
  readonly animation?: MobAnimationInput
  readonly endermanState?: Readonly<{ angry: boolean }>
  /** State projection for a `wither` entity, compatible with mc-sim. */
  readonly witherState?: WitherVisualStateInput
  /** Projectile projection for a `wither_skull` entity, compatible with mc-sim. */
  readonly witherSkullProjectile?: WitherSkullVisualInput
}

type RenderEntityEncoded = Readonly<{
  readonly animation?: Schema.Codec.Encoded<typeof MobAnimationInputSchema>
  readonly blockLight?: number
  readonly bodyYawRadians?: number
  readonly category?: EntityRenderCategory
  readonly dimension?: Dimension
  readonly endermanState?: Readonly<{ angry: boolean }>
  readonly feetPosition: Readonly<{ readonly x: number; readonly y: number; readonly z: number }>
  readonly facingRadians?: number
  readonly headYawRadians?: number
  readonly id: string
  readonly itemId?: ItemType
  readonly kind: string
  readonly pitchRadians?: number
  readonly skyLight?: number
  readonly witherSkullProjectile?: WitherSkullVisualInput
  readonly witherState?: WitherVisualStateInput
}>

const RenderEntityPositionSchema: Schema.Codec<RenderEntity['feetPosition']> = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  z: Schema.Finite,
})

const LIGHT_FIELDS_ARE_BOTH_PRESENT_OR_OMITTED =
  'Block and sky light must both be present or both be omitted'

/** Runtime validation for the complete entity DTO accepted by `syncEntities`. */
export const RenderEntitySchema: Schema.Codec<RenderEntity, RenderEntityEncoded> = Schema.Struct({
  animation: Schema.optionalKey(MobAnimationInputSchema),
  blockLight: Schema.optionalKey(EntityRenderLightLevelSchema),
  bodyYawRadians: Schema.optionalKey(EntityRenderYawRadiansSchema),
  category: Schema.optionalKey(Schema.Literals(['hostile', 'passive', 'item'])),
  dimension: Schema.optionalKey(Schema.Literals(['overworld', 'nether', 'end'])),
  endermanState: Schema.optionalKey(Schema.Struct({ angry: Schema.Boolean })),
  facingRadians: Schema.optionalKey(EntityRenderYawRadiansSchema),
  feetPosition: RenderEntityPositionSchema,
  headYawRadians: Schema.optionalKey(EntityRenderYawRadiansSchema),
  id: EntityRenderIdentifierSchema,
  itemId: Schema.optionalKey(Schema.Literals(ITEM_TYPES)),
  kind: Schema.String,
  pitchRadians: Schema.optionalKey(EntityRenderPitchRadiansSchema),
  skyLight: Schema.optionalKey(EntityRenderLightLevelSchema),
  witherSkullProjectile: Schema.optionalKey(WitherSkullVisualInputSchema),
  witherState: Schema.optionalKey(WitherVisualStateInputSchema),
}).check(Schema.makeFilter<RenderEntity>((entity) =>
  entity.blockLight === undefined && entity.skyLight === undefined ||
    entity.blockLight !== undefined && entity.skyLight !== undefined ||
    LIGHT_FIELDS_ARE_BOTH_PRESENT_OR_OMITTED,
))

const RenderEntityArraySchema: Schema.Codec<ReadonlyArray<RenderEntity>, ReadonlyArray<RenderEntityEncoded>> =
  Schema.Array(RenderEntitySchema)

/** Decode untrusted `syncEntities` input and reject unknown keys throughout the DTO. */
export const decodeRenderEntities = (
  input: unknown,
): Result.Result<ReadonlyArray<RenderEntity>, Schema.SchemaError> =>
  Schema.decodeUnknownResult(RenderEntityArraySchema, { onExcessProperty: 'error' })(input)

export type WorldRendererEntityModelDiagnostic = Readonly<{
  readonly entityId: EntityRenderIdentifier
  readonly issue: EntityModelResolutionIssue | EntityTextureResolutionIssue
}>

export type RenderedChunkCount = Brand.Branded<number, 'RenderedChunkCount'>
const MIN_RENDERED_CHUNKS = 0
export const RenderedChunkCountSchema: Schema.Codec<RenderedChunkCount, number> = Schema.Int
  .check(Schema.isGreaterThanOrEqualTo(MIN_RENDERED_CHUNKS))
  .pipe(Schema.brand('RenderedChunkCount'))

export type FrameStatistics = Readonly<{ totalChunks: RenderedChunkCount; visibleChunks: RenderedChunkCount }>
const FrameStatisticsSchema = Schema.Struct({
  totalChunks: RenderedChunkCountSchema,
  visibleChunks: RenderedChunkCountSchema,
})

/**
 * The renderer, as its owner holds it.
 *
 * `DrawPort` is the part the FRAME needs; the rest is the part the chunk-sync
 * path needs, and they are one object because they share the scene. Splitting
 * them would mean two handles to one `Scene`, and the second one would be the
 * one somebody eventually adds a light to.
 */
export type WorldRenderer = DrawPort & {
  readonly frameStatistics: Effect.Effect<FrameStatistics | undefined>
  readonly enableUploadObservation?: () => void
  readonly readChunkUpload?: (key: ChunkKey) => Effect.Effect<ChunkUploadSnapshot | undefined>
  /** Canvas weather runtime. Call once per simulation frame. */
  readonly weather: WeatherRenderer
  /** Apply a precomputed sky, sun and fog state without recreating GPU resources. */
  readonly setEnvironment: (environment: RenderEnvironmentPlan) => Effect.Effect<void>
  /** Update time derived from the production frame for dropped-item motion. */
  readonly setEntityAnimationTimeSeconds: (seconds: AnimationSeconds) => Effect.Effect<void>
  /**
   * Put a chunk's geometry in the scene, replacing whatever was there.
   *
   * Replacing, not adding: mc-worldgen's dirty-chunk notification reports a
   * coordinate CHANGED, and the same coordinate changes repeatedly — a falling
   * column of sand dirties one chunk many times (docs/public-api.md §3.1). An
   * `addChunk` would leak a mesh per edit.
   */
  readonly setChunk: (key: ChunkKey, buffers: ChunkGeometryBuffers) => Effect.Effect<void>
  /**
   * Replace many chunks while copying the chunk registry only once.
   *
   * Updates are applied in order, so duplicate keys retain `setChunk`'s
   * replacement semantics and the final entry wins.
   */
  readonly setChunks: (updates: ReadonlyArray<ChunkGeometryUpdate>) => Effect.Effect<void>
  /**
   * Take a chunk out of the scene and release its GPU buffers.
   *
   * `BufferGeometry` needs an explicit `dispose()` — docs/public-api.md §3.3
   * lists "ジオメトリの破棄タイミング" as an open design question and this is the
   * half of the answer that is not open: whoever removes the mesh disposes the
   * geometry, in the same call, because there is no other moment at which the
   * renderer can know the geometry is unreferenced.
   */
  readonly removeChunk: (key: ChunkKey) => Effect.Effect<void>
  /** Which chunks are currently in the scene. Diagnostics and tests. */
  readonly chunkKeys: Effect.Effect<ReadonlyArray<ChunkKey>>
  /** Reconcile the complete visible entity set by stable entity id. */
  readonly syncEntities: (entities: unknown) => Effect.Effect<void, Schema.SchemaError>
  /** Validate a complete host frame and reconcile only entities in the configured scene dimension. */
  readonly syncEntityFrame: (
    input: unknown,
  ) => Effect.Effect<void, Schema.SchemaError | AnimationClockInputError>
  /** Number of logical entities currently owned by the renderer. */
  readonly entityCount: Effect.Effect<number>
  /** Last reconciled renderer DTOs, detached from caller-owned values. */
  readonly entitySnapshot: Effect.Effect<ReadonlyArray<RenderEntity>>
  /** Typed catalog failures from the latest entity reconciliation pass. */
  readonly entityModelDiagnostics: Effect.Effect<ReadonlyArray<WorldRendererEntityModelDiagnostic>>
  /** Frames actually submitted to the GPU by this renderer. */
  readonly framesRendered: Effect.Effect<number>
  /** The latest post-processing plan supplied by the frame pipeline. */
  readonly postProcessingChain: Effect.Effect<ReadonlyArray<PostProcessingStep>>
  /** Add an object to the world scene. */
  readonly attachSceneObject: (object: ThreeObject3D) => Effect.Effect<void>
  /** Remove an object without assuming ownership of its resources. */
  readonly detachSceneObject: (object: ThreeObject3D) => Effect.Effect<void>
  /** Add an object to the camera-space scene. */
  readonly attachCameraObject: (object: ThreeObject3D) => Effect.Effect<void>
  /** Remove a camera-space object without assuming ownership of its resources. */
  readonly detachCameraObject: (object: ThreeObject3D) => Effect.Effect<void>
  /** Release the renderer, all cached geometry, and every shared material. */
  readonly dispose: Effect.Effect<void>
}

/**
 * How the one shared material gets built.
 *
 * A THUNK AND NOT A MATERIAL, so that the renderer still owns the lifetime. The
 * material is disposed in `dispose` alongside the geometries, and a caller that
 * handed over an already-constructed instance would have no way to know whether
 * it may still use it — `WorldRenderer` would be taking ownership of a value it
 * did not create, which is the one arrangement `DrawPort` and `LightSampler`
 * both avoid.
 *
 * The host closes over its own `three` namespace to write one. That is why this
 * takes no arguments: a factory parameterised by the surface would have to name
 * WHICH surface, and the textured path's is `ThreeShaderSurface` — a different
 * type with a fourth parameter. A thunk is agnostic to which one the host holds.
 */
export type MaterialFactory<TMaterial extends ThreeMaterial> = () => TMaterial

/** Everything a caller may vary. Each field's default is documented above. */
export type WorldRendererOptions<
  TMaterial extends ThreeMaterial = ThreeMaterial,
  TEntityMaterial extends ThreeMaterial = TMaterial,
  TItemIconTexture extends ThreeTexture = ThreeMaterialTexture<TMaterial>,
> = {
  readonly fovDegrees?: number
  readonly nearPlane?: number
  readonly farPlane?: number
  /** Host-owned mc-sim setting. When supplied, chunks beyond this Chebyshev radius are hidden. */
  readonly renderDistance?: RenderDistanceChunks
  readonly clearColor?: number
  /** Initial daylight in the inclusive 0..1 range; invalid values fail with `SchemaError`. */
  readonly daylight?: number
  /** Initial dimension; absent means `overworld`, the sky every caller got before dimensions existed. */
  readonly dimension?: Dimension
  /** Port used by a shader material to receive the same plan as the canvas clear colour. */
  readonly applyMaterialEnvironment?: (environment: RenderEnvironmentPlan) => void
  /** Draw edges instead of filled faces. For diagnosing a geometry, not for play. */
  readonly wireframe?: boolean
  /**
   * Build the shared material. Defaults to the unlit `MeshBasicMaterial`.
   *
   * THIS IS THE SWITCH BETWEEN THE TWO LIGHTING PATHS, and it is a port rather
   * than a `textured: boolean` for the reason `DrawPort`'s header gives: what a
   * richer host adds is a port, not a branch. Supplying
   * `chunkShaderMaterialFactory` puts the renderer on the packed-light path that
   * `domain/chunk-shader.ts` decodes; supplying nothing leaves it on the grey
   * unlit one, which is what Node, `apps/preview-render` and every consumer
   * without an atlas image are honestly in.
   *
   * `wireframe` is ignored when this is supplied, because a `ShaderMaterial`
   * has no such flag — its rasterisation is its own source. That is a real
   * asymmetry and not an oversight: the wireframe option exists to diagnose a
   * geometry, and the geometry is the same on both paths.
   */
  readonly material?: MaterialFactory<TMaterial>
  /** Build the shared entity material, including its texture atlas when supplied. */
  readonly entityMaterial?: MaterialFactory<TEntityMaterial>
  /** Material for alpha-tested atlas tiles. Defaults to `material`. */
  readonly cutoutMaterial?: MaterialFactory<TMaterial>
  /** Blended, face-sorted glass, fluids, and water. Defaults to `material`. */
  readonly transparentMaterial?: MaterialFactory<TMaterial>
  readonly weather?: WeatherFrameOptions
  /** Optional host-owned compositor; absent in headless and preview renders. */
  readonly postProcessing?: PostProcessingRendererFactory
  readonly beforeDraw?: ((camera: MirroredCameraState) => Effect.Effect<void, unknown>) | undefined
  readonly readFovScale?: (() => FovScaleEncoded | undefined) | undefined
  /** Texture atlas used to draw dropped-item billboards; `null` leaves icon planes untextured. */
  readonly itemIconAtlasTexture?: TItemIconTexture | null
}

const weatherFrameOptionsWithFarPlane = (
  options: WeatherFrameOptions,
  farPlane: number | undefined,
): unknown => {
  if (typeof farPlane === 'undefined') {
    return options
  }
  return { ...options, farPlane }
}

const resolveWorldRendererWeatherOptions = (
  options: WorldRendererOptions,
): Result.Result<WeatherFrameOptions, Schema.SchemaError> => {
  const supplied = decodeWeatherFrameOptions(options.weather)
  if (Result.isFailure(supplied)) {
    return Result.fail(supplied.failure)
  }
  return decodeWeatherFrameOptions(weatherFrameOptionsWithFarPlane(supplied.success, options.farPlane))
}

const weatherParticleCapacity = (options: WeatherFrameOptions): number => {
  if (typeof options.particleCapacity !== 'undefined') {
    return options.particleCapacity
  }
  return DEFAULT_WEATHER_CAPACITY
}

export type PostProcessingRenderer = {
  readonly render: (chain: ReadonlyArray<PostProcessingStep>) => void
  readonly resize: (width: number, height: number) => void
  readonly dispose: () => void
}

export type PostProcessingRendererFactory = (surface: {
  readonly renderer: ThreeWebGLRenderer
  readonly scene: ThreeScene
  readonly camera: ThreeCamera
  readonly viewport: Viewport
}) => PostProcessingRenderer

/** The drawing surface's size in device-independent pixels. */
export type Viewport = {
  readonly width: number
  readonly height: number
}

/**
 * `setSize`'s third argument, spelled out because the value is load-bearing.
 *
 * FALSE means "do not write an inline style on the canvas". ts-minecraft
 * `packages/rendering/infrastructure/renderer/renderer-service.ts:19-22`
 * carries the reason verbatim: "the canvas display size is owned by the CSS
 * 100vw/100vh rule. Letting three.js write a fixed-px inline style would freeze
 * clientWidth and break window-resize detection." mc-compose's `index.html`
 * sets exactly that rule on `#game-canvas`.
 */
const UPDATE_CANVAS_STYLE = false

/**
 * An aspect ratio that cannot produce a degenerate projection.
 *
 * A canvas that is not laid out yet reports `clientWidth === 0`, and 0/0 is
 * NaN. `PerspectiveCamera` accepts the NaN silently and every vertex projects
 * to nothing — a black screen with no error anywhere, which is the single
 * hardest renderer failure to attribute. One is the identity aspect and is
 * visibly wrong only in being square.
 */
/** The smallest usable viewport dimension: below this, the aspect ratio would be degenerate. */
const DEGENERATE_DIMENSION = 0
/** The identity aspect ratio: the safe fallback for a viewport that has no real size yet. */
const IDENTITY_ASPECT = 1

const safeAspect = (viewport: Viewport): number => {
  if (viewport.width > DEGENERATE_DIMENSION && viewport.height > DEGENERATE_DIMENSION) {
    return viewport.width / viewport.height
  }
  return IDENTITY_ASPECT
}

type ResolvedWorldRendererSettings = Readonly<{
  readonly fovDegrees: number
  readonly nearPlane: number
  readonly farPlane: number
  readonly weatherCapacity: number
  readonly initialAspect: number
  readonly initialEnvironment: RenderEnvironmentPlan
  readonly weatherOptions: WeatherFrameOptions
}>

const resolveWorldRendererSettings = (
  options: Pick<WorldRendererOptions, 'daylight' | 'dimension' | 'farPlane' | 'fovDegrees' | 'nearPlane' | 'renderDistance'>,
  viewport: Viewport,
): Result.Result<ResolvedWorldRendererSettings, Schema.SchemaError> => {
  const {
    daylight: daylightOption,
    dimension,
    farPlane: farPlaneOption,
    renderDistance,
  } = options
  const weatherOptions = resolveWorldRendererWeatherOptions(options)
  return Result.flatMap(weatherOptions, (resolvedWeatherOptions) => {
    let derivedFarPlane = CAMERA_FAR_PLANE
    if (renderDistance !== undefined) {
      derivedFarPlane = Math.max(
        CAMERA_FAR_PLANE,
        renderDistance * CHUNK_SIZE * RENDER_DISTANCE_FAR_PLANE_MULTIPLIER + CHUNK_HEIGHT,
      )
    }
    let farPlane = derivedFarPlane
    if (farPlaneOption !== undefined) {
      farPlane = farPlaneOption
    }
    let daylight = FULL_SUN_INTENSITY
    if (daylightOption !== undefined) {
      daylight = daylightOption
    }
    return Result.map(planRenderEnvironment(daylight, farPlane, dimension), (initialEnvironment) => ({
      farPlane,
      fovDegrees: options.fovDegrees ?? CAMERA_FOV_DEGREES,
      initialAspect: safeAspect(viewport),
      initialEnvironment,
      nearPlane: options.nearPlane ?? CAMERA_NEAR_PLANE,
      weatherCapacity: weatherParticleCapacity(resolvedWeatherOptions),
      weatherOptions: resolvedWeatherOptions,
    }))
  })
}

/** One frame's advance on the submitted-frame counter. */
const FRAME_STEP = 1
const CHUNK_COUNT_STEP = 1

/**
 * Whether a chunk mesh should be drawn this frame: it has bounds (an empty
 * chunk has none) and those bounds intersect the frustum.
 */
const isBoundsVisible = (
  bounds: AxisAlignedBounds | undefined,
  frustum: ReturnType<typeof preparePerspectiveFrustum>,
): boolean => {
  if (!bounds) {
    return false
  }
  return aabbIntersectsPreparedPerspectiveFrustum(bounds, frustum)
}

const updateOneChunkVisibility = <TGeometry>(input: Readonly<{
  entry: ChunkEntry<TGeometry>
  frustum: ReturnType<typeof preparePerspectiveFrustum>
  key: ChunkKey
  mirrored: MirroredCameraState
  renderDistance: WorldRendererOptions['renderDistance']
}>): Result.Result<boolean, RenderDistanceCullingError> =>
  Result.map(distanceVisibility(input.key, input.mirrored.position, input.renderDistance), (withinDistance) => {
    const visible = withinDistance && isBoundsVisible(input.entry.bounds, input.frustum)
    for (const mesh of input.entry.meshes) { mesh.visible = visible }
    return visible
  })

const combineBounds = (
  bounds: AxisAlignedBounds | undefined,
  nextBounds: AxisAlignedBounds | undefined,
): AxisAlignedBounds | undefined => {
  if (bounds === undefined) {
    return nextBounds
  }
  if (nextBounds === undefined) {
    return bounds
  }
  return {
    max: {
      x: Math.max(bounds.max.x, nextBounds.max.x),
      y: Math.max(bounds.max.y, nextBounds.max.y),
      z: Math.max(bounds.max.z, nextBounds.max.z),
    },
    min: {
      x: Math.min(bounds.min.x, nextBounds.min.x),
      y: Math.min(bounds.min.y, nextBounds.min.y),
      z: Math.min(bounds.min.z, nextBounds.min.z),
    },
  }
}

type TransformableThreeMesh = ThreeMesh & {
  readonly position: ThreeVector3
  readonly rotation: ThreeEuler
  readonly scale: ThreeVector3
}

/** One entity visual part's live mesh, keyed for reconciliation against the next plan. */
type EntityPartEntry = {
  readonly id: string
  readonly color: readonly [number, number, number]
  readonly brightnessFactor: number
  readonly geometry: ThreeBufferGeometry
  readonly iconUv: TileUvBounds | undefined
  readonly mesh: TransformableThreeMesh
}

/** A synced entity's own projection and its current live parts. */
type EntityEntry = {
  readonly entity: RenderEntity
  readonly visual: EntityVisualPlan
  readonly parts: ReadonlyArray<EntityPartEntry>
}

type PlannedEntity = Readonly<{
  readonly entity: RenderEntity
  readonly visual: EntityVisualPlan
}>

/** Working state for one `syncEntities` reconciliation pass. */
type ReconcileContext = {
  readonly current: ReadonlyMap<string, EntityEntry>
  readonly next: Map<string, EntityEntry>
}

const NO_ENTITY_ROTATION = 0
const ITEM_CENTER_Z = 0
const ITEM_ICON_NORMAL_X = 0
const ITEM_ICON_NORMAL_Y = 0
const ITEM_ICON_NORMAL_Z = 1
const ITEM_ICON_NORMALS = [
  ITEM_ICON_NORMAL_X, ITEM_ICON_NORMAL_Y, ITEM_ICON_NORMAL_Z,
  ITEM_ICON_NORMAL_X, ITEM_ICON_NORMAL_Y, ITEM_ICON_NORMAL_Z,
  ITEM_ICON_NORMAL_X, ITEM_ICON_NORMAL_Y, ITEM_ICON_NORMAL_Z,
  ITEM_ICON_NORMAL_X, ITEM_ICON_NORMAL_Y, ITEM_ICON_NORMAL_Z,
] as const
const ITEM_ROTATION_X = 0
const ITEM_ICON_CENTER_Y = 0.2
const ITEM_ICON_UV_COMPONENTS = 2
const ITEM_ICON_QUAD_VERTEX_0 = 0
const ITEM_ICON_QUAD_VERTEX_1 = 1
const ITEM_ICON_QUAD_VERTEX_2 = 2
const ITEM_ICON_QUAD_VERTEX_3 = 3
const ITEM_ICON_MATERIAL_SIDE: ThreeMaterialSide = THREE_DOUBLE_SIDE
const FULL_ENTITY_BRIGHTNESS_FACTOR = 1
const INITIAL_ENTITY_ANIMATION_TIME_SECONDS = 0
const HALF_TURN_DIVISOR = 2
const DROPPED_ITEM_SPIN_RADIANS_PER_SECOND = Math.PI / HALF_TURN_DIVISOR
const DROPPED_ITEM_BOB_RADIANS_PER_SECOND = Math.PI * HALF_TURN_DIVISOR
const DROPPED_ITEM_BOB_AMPLITUDE = 0.035


const isHeadPart = (part: EntityVisualPartPlan): boolean =>
  part.role === 'head' || part.role === 'eye' || part.role === 'beak' || part.role === 'snout'

const applyEntityPartPosition = (
  mesh: TransformableThreeMesh,
  visual: EntityVisualPlan,
  part: EntityVisualPartPlan,
): void => {
  const facing = visual.facingRadians
  const cosine = Math.cos(facing)
  const sine = Math.sin(facing)
  const [centerX, centerY, centerZ] = part.center
  mesh.position.set(
    visual.position.x + centerX * cosine + centerZ * sine,
    visual.position.y + centerY,
    visual.position.z - centerX * sine + centerZ * cosine,
  )
}

const applyEntityPartScale = (mesh: TransformableThreeMesh, part: EntityVisualPartPlan): void => {
  const [sizeX, sizeY, sizeZ] = part.size
  mesh.scale.set(sizeX, sizeY, sizeZ)
}

const entityPartPitchAndYaw = (
  part: EntityVisualPartPlan,
  entity: RenderEntity,
  facing: number,
): readonly [number, number] => {
  if (!isHeadPart(part)) {
    return [NO_ENTITY_ROTATION, facing]
  }
  return [entity.pitchRadians ?? NO_ENTITY_ROTATION, entity.headYawRadians ?? facing]
}

const hasMatchingIconUv = (previous: EntityPartEntry, plan: EntityVisualPartPlan): boolean => {
  let planIconUv: TileUvBounds | undefined = undefined
  if ('iconUv' in plan) {
    planIconUv = plan.iconUv
  }
  return previous.iconUv?.u0 === planIconUv?.u0 && previous.iconUv?.v0 === planIconUv?.v0 &&
    previous.iconUv?.u1 === planIconUv?.u1 && previous.iconUv?.v1 === planIconUv?.v1
}

const matchesEntityPart = (
  previous: EntityPartEntry | undefined,
  plan: EntityVisualPartPlan,
  brightnessFactor: number,
): previous is EntityPartEntry => {
  if (previous === undefined || plan.id !== previous.id) {
    return false
  }
  let planBrightnessFactor = brightnessFactor
  if ('iconUv' in plan) {
    planBrightnessFactor = FULL_ENTITY_BRIGHTNESS_FACTOR
  }
  if (previous.brightnessFactor !== planBrightnessFactor) {
    return false
  }
  if (!hasMatchingIconUv(previous, plan)) {
    return false
  }
  return !plan.color.some((component, colorIndex) => component !== previous.color[colorIndex])
}

const matchingEntityParts = (
  entry: EntityEntry,
  plans: EntityVisualPlan['parts'],
  brightnessFactor: number,
): ReadonlyArray<readonly [EntityPartEntry, EntityVisualPartPlan]> | undefined => {
  if (plans.length !== entry.parts.length) { return undefined }
  const pairs: Array<readonly [EntityPartEntry, EntityVisualPartPlan]> = []
  for (const [index, plan] of plans.entries()) {
    const previous = entry.parts[index]
    if (!matchesEntityPart(previous, plan, brightnessFactor)) { return undefined }
    pairs.push([previous, plan])
  }
  return pairs
}

/** The unit cube's extent from its centre along each axis: a block is one unit wide, centred on the origin. */
const CUBE_MIN = -0.5
const CUBE_MAX = 0.5

/** The unit cube's eight corners, in the winding order `unitCubeBuffers`'s face list assumes. */
const CUBE_VERTEX_0 = 0
const CUBE_VERTEX_1 = 1
const CUBE_VERTEX_2 = 2
const CUBE_VERTEX_3 = 3
const CUBE_VERTEX_4 = 4
const CUBE_VERTEX_5 = 5
const CUBE_VERTEX_6 = 6
const CUBE_VERTEX_7 = 7
const CUBE_FACE_CORNER_0 = 0
const CUBE_FACE_CORNER_1 = 1
const CUBE_FACE_CORNER_2 = 2
const CUBE_FACE_CORNER_3 = 3
const CUBE_FACE_TRIANGLE_CORNER_INDICES = [
  CUBE_FACE_CORNER_0,
  CUBE_FACE_CORNER_1,
  CUBE_FACE_CORNER_2,
  CUBE_FACE_CORNER_0,
  CUBE_FACE_CORNER_2,
  CUBE_FACE_CORNER_3,
] as const

/** Each face needs its own four vertices so all six faces can use the complete atlas tile. */
const UNIT_CUBE_VERTEX_COUNT = 24
const ITEM_ICON_QUAD_INDICES = [
  ITEM_ICON_QUAD_VERTEX_0,
  ITEM_ICON_QUAD_VERTEX_1,
  ITEM_ICON_QUAD_VERTEX_2,
  ITEM_ICON_QUAD_VERTEX_0,
  ITEM_ICON_QUAD_VERTEX_2,
  ITEM_ICON_QUAD_VERTEX_3,
] as const

const UNIT_CUBE_FACE_VERTEX_COUNT = 4
const UNIT_CUBE_FACE_COUNT = 6
const UNIT_CUBE_FACE_TRIANGLE_INDEX_COUNT = 6
const ENTITY_UV_COMPONENTS = 2
const RED_COLOR_COMPONENT_INDEX = 0
const GREEN_COLOR_COMPONENT_INDEX = 1
const BLUE_COLOR_COMPONENT_INDEX = 2
const MAX_ENTITY_LIGHT_LEVEL = 15
const BASE_ENTITY_LIGHT_FACTOR = 0.45
const SKY_ENTITY_LIGHT_FACTOR = 0.55
const ENTITY_LIGHT_GEOMETRY_SEPARATOR = '|'
const ENTITY_MODEL_GEOMETRY_SEPARATOR = ':'
const NO_ENTITY_WALK_AMOUNT = 0

const entityAnimationStateFor = (walkAmount: number): MobAnimationInput['state'] => {
  if (walkAmount > NO_ENTITY_WALK_AMOUNT) {
    return 'walk'
  }
  return 'idle'
}

const entityBrightnessFactor = (entity: RenderEntity, sunIntensity: number): number => {
  if (entity.blockLight === undefined || entity.skyLight === undefined) {
    return FULL_ENTITY_BRIGHTNESS_FACTOR
  }
  const blockLight = entity.blockLight / MAX_ENTITY_LIGHT_LEVEL
  const skyLight = entity.skyLight / MAX_ENTITY_LIGHT_LEVEL * sunIntensity
  return BASE_ENTITY_LIGHT_FACTOR + SKY_ENTITY_LIGHT_FACTOR * Math.max(blockLight, skyLight)
}

const entityGeometryKey = (
  kind: string,
  color: readonly [number, number, number],
  brightnessFactor: number,
): string => {
  const colorKey = color.join(',')
  if (brightnessFactor === FULL_ENTITY_BRIGHTNESS_FACTOR) {
    return `${kind}${ENTITY_MODEL_GEOMETRY_SEPARATOR}${colorKey}`
  }
  return `${kind}${ENTITY_MODEL_GEOMETRY_SEPARATOR}${colorKey}${ENTITY_LIGHT_GEOMETRY_SEPARATOR}${brightnessFactor}`
}

type CubeVertex = typeof CUBE_VERTEX_0 | typeof CUBE_VERTEX_1 | typeof CUBE_VERTEX_2 | typeof CUBE_VERTEX_3 |
  typeof CUBE_VERTEX_4 | typeof CUBE_VERTEX_5 | typeof CUBE_VERTEX_6 | typeof CUBE_VERTEX_7

const CUBE_CORNERS: Readonly<Record<CubeVertex, readonly [number, number, number]>> = {
  [CUBE_VERTEX_0]: [CUBE_MIN, CUBE_MIN, CUBE_MIN], [CUBE_VERTEX_1]: [CUBE_MAX, CUBE_MIN, CUBE_MIN],
  [CUBE_VERTEX_2]: [CUBE_MAX, CUBE_MAX, CUBE_MIN], [CUBE_VERTEX_3]: [CUBE_MIN, CUBE_MAX, CUBE_MIN],
  [CUBE_VERTEX_4]: [CUBE_MIN, CUBE_MIN, CUBE_MAX], [CUBE_VERTEX_5]: [CUBE_MAX, CUBE_MIN, CUBE_MAX],
  [CUBE_VERTEX_6]: [CUBE_MAX, CUBE_MAX, CUBE_MAX], [CUBE_VERTEX_7]: [CUBE_MIN, CUBE_MAX, CUBE_MAX],
}

type CubeFace = readonly [CubeVertex, CubeVertex, CubeVertex, CubeVertex]
type EntityFaceUv = readonly [number, number]
type EntityFaceUvSet = readonly [EntityFaceUv, EntityFaceUv, EntityFaceUv, EntityFaceUv]

const ENTITY_CUBE_FACE_CORNER_INDICES = [
  CUBE_VERTEX_0,
  CUBE_VERTEX_1,
  CUBE_VERTEX_2,
  CUBE_VERTEX_3,
] as const

type EntityCubeBuffers = { colors: Uint8Array; normals: Float32Array; positions: Float32Array; uvs: Float32Array }
type CubeFaceVertexInput = Readonly<{
  buffers: EntityCubeBuffers
  color: readonly [number, number, number]
  cornerIndex: typeof ENTITY_CUBE_FACE_CORNER_INDICES[number]
  face: CubeFace
  faceIndex: number
  faceUvs: EntityFaceUvSet
  normal: Float32Array
  brightnessFactor: number
}>

const cubeFaceNormal = (face: CubeFace): Float32Array => {
  const first = CUBE_CORNERS[face[CUBE_FACE_CORNER_0]]
  const second = CUBE_CORNERS[face[CUBE_FACE_CORNER_1]]
  const third = CUBE_CORNERS[face[CUBE_FACE_CORNER_2]]
  return triangleNormals(new Float32Array([...first, ...second, ...third])).subarray(FIRST_COMPONENT_INDEX, POSITION_COMPONENTS)
}

const writeCubeFaceVertex = (input: CubeFaceVertexInput): void => {
  const { buffers, color, cornerIndex, face, faceIndex, faceUvs, normal, brightnessFactor } = input
  const cubeCornerIndex = face[cornerIndex]
  const vertexIndex = faceIndex * UNIT_CUBE_FACE_VERTEX_COUNT + cornerIndex
  const positionOffset = vertexIndex * POSITION_COMPONENTS
  buffers.positions.set(CUBE_CORNERS[cubeCornerIndex], positionOffset)
  buffers.normals.set(normal, positionOffset)
  const colorOffset = vertexIndex * COLOR_COMPONENTS
  buffers.colors.set([
    Math.round(color[RED_COLOR_COMPONENT_INDEX] * brightnessFactor),
    Math.round(color[GREEN_COLOR_COMPONENT_INDEX] * brightnessFactor),
    Math.round(color[BLUE_COLOR_COMPONENT_INDEX] * brightnessFactor),
  ], colorOffset)
  const uvOffset = vertexIndex * ENTITY_UV_COMPONENTS
  buffers.uvs.set(faceUvs[cornerIndex], uvOffset)
}

const CUBE_FACES: ReadonlyArray<CubeFace> = [
  [CUBE_VERTEX_0, CUBE_VERTEX_3, CUBE_VERTEX_2, CUBE_VERTEX_1],
  [CUBE_VERTEX_4, CUBE_VERTEX_5, CUBE_VERTEX_6, CUBE_VERTEX_7],
  [CUBE_VERTEX_0, CUBE_VERTEX_4, CUBE_VERTEX_7, CUBE_VERTEX_3],
  [CUBE_VERTEX_1, CUBE_VERTEX_2, CUBE_VERTEX_6, CUBE_VERTEX_5],
  [CUBE_VERTEX_0, CUBE_VERTEX_1, CUBE_VERTEX_5, CUBE_VERTEX_4],
  [CUBE_VERTEX_3, CUBE_VERTEX_7, CUBE_VERTEX_6, CUBE_VERTEX_2],
]

const entityFaceUvs = (
  [uMinimum, vMinimum, uMaximum, vMaximum]: EntityVisualPlan['textureCoordinates'],
): EntityFaceUvSet => [
  [uMinimum, vMinimum], [uMinimum, vMaximum], [uMaximum, vMaximum], [uMaximum, vMinimum],
]

const writeCubeFace = (
  faceIndex: number,
  face: CubeFace,
  color: readonly [number, number, number],
  brightnessFactor: number,
  faceUvs: EntityFaceUvSet,
  buffers: EntityCubeBuffers,
): void => {
  const normal = cubeFaceNormal(face)
  for (const cornerIndex of ENTITY_CUBE_FACE_CORNER_INDICES) {
    writeCubeFaceVertex({ brightnessFactor, buffers, color, cornerIndex, face, faceIndex, faceUvs, normal })
  }
}

const writeCubeFaceIndices = (faceIndex: number, indices: Uint32Array): void =>
  CUBE_FACE_TRIANGLE_CORNER_INDICES.forEach((cornerIndex, index) => {
    indices[faceIndex * UNIT_CUBE_FACE_TRIANGLE_INDEX_COUNT + index] =
      faceIndex * UNIT_CUBE_FACE_VERTEX_COUNT + cornerIndex
  })

type EntityCubeGeometryBuffers = EntityCubeBuffers & Readonly<{ indices: Uint32Array }>

const makeEntityCubeGeometryBuffers = (): EntityCubeGeometryBuffers => ({
  colors: new Uint8Array(UNIT_CUBE_VERTEX_COUNT * COLOR_COMPONENTS),
  indices: new Uint32Array(UNIT_CUBE_FACE_COUNT * UNIT_CUBE_FACE_TRIANGLE_INDEX_COUNT),
  normals: new Float32Array(UNIT_CUBE_VERTEX_COUNT * POSITION_COMPONENTS),
  positions: new Float32Array(UNIT_CUBE_VERTEX_COUNT * POSITION_COMPONENTS),
  uvs: new Float32Array(UNIT_CUBE_VERTEX_COUNT * ENTITY_UV_COMPONENTS),
})

const unitCubeBuffers = (
  color: readonly [number, number, number],
  brightnessFactor: number,
  textureCoordinates: EntityVisualPlan['textureCoordinates'],
) => {
  const buffers = makeEntityCubeGeometryBuffers()
  const faceUvs = entityFaceUvs(textureCoordinates)
  for (const [faceIndex, face] of CUBE_FACES.entries()) {
    writeCubeFace(faceIndex, face, color, brightnessFactor, faceUvs, buffers)
    writeCubeFaceIndices(faceIndex, buffers.indices)
  }
  return buffers
}

const itemIconBuffers = (bounds: TileUvBounds) => ({
  indices: new Uint32Array(ITEM_ICON_QUAD_INDICES),
  normals: new Float32Array(ITEM_ICON_NORMALS),
  positions: new Float32Array([
    CUBE_MIN, CUBE_MIN, ITEM_CENTER_Z,
    CUBE_MAX, CUBE_MIN, ITEM_CENTER_Z,
    CUBE_MAX, CUBE_MAX, ITEM_CENTER_Z,
    CUBE_MIN, CUBE_MAX, ITEM_CENTER_Z,
  ]),
  uvs: new Float32Array([
    bounds.u0, bounds.v0,
    bounds.u1, bounds.v0,
    bounds.u1, bounds.v1,
    bounds.u0, bounds.v1,
  ]),
})

/** `entity.category`, present only when the source entity has one. */
const copiedCategory = (entity: RenderEntity): Pick<RenderEntity, 'category'> => {
  if (typeof entity.category === 'undefined') {
    return {}
  }
  return { category: entity.category }
}

const copiedItemId = (entity: RenderEntity): Pick<RenderEntity, 'itemId'> => {
  if (typeof entity.itemId === 'undefined') {
    return {}
  }
  return { itemId: entity.itemId }
}

/** `entity.facingRadians`, present only when the source entity has one. */
const copiedFacingRadians = (entity: RenderEntity): Pick<RenderEntity, 'facingRadians'> => {
  if (typeof entity.facingRadians === 'undefined') {
    return {}
  }
  return { facingRadians: entity.facingRadians }
}

const copiedEntityFrameFields = (
  entity: RenderEntity,
): Pick<RenderEntity, 'dimension' | 'bodyYawRadians' | 'headYawRadians' | 'pitchRadians' | 'blockLight' | 'skyLight'> => ({
  ...(entity.dimension !== undefined && { dimension: entity.dimension }),
  ...(entity.bodyYawRadians !== undefined && { bodyYawRadians: entity.bodyYawRadians }),
  ...(entity.headYawRadians !== undefined && { headYawRadians: entity.headYawRadians }),
  ...(entity.pitchRadians !== undefined && { pitchRadians: entity.pitchRadians }),
  ...(entity.blockLight !== undefined && { blockLight: entity.blockLight }),
  ...(entity.skyLight !== undefined && { skyLight: entity.skyLight }),
})

/** A detached copy of `entity.animation`, present only when the source entity has one. */
const copiedAnimation = (entity: RenderEntity): Pick<RenderEntity, 'animation'> => {
  if (typeof entity.animation === 'undefined') {
    return {}
  }
  return { animation: { ...entity.animation } }
}

/** A detached copy of `entity.witherState`, present only when the source entity has one. */
const copiedWitherState = (entity: RenderEntity): Pick<RenderEntity, 'witherState'> => {
  const { witherState } = entity
  if (typeof witherState === 'undefined') {
    return {}
  }
  return {
    witherState: {
      ...witherState,
      feetPosition: { ...witherState.feetPosition },
      velocity: { ...witherState.velocity },
    },
  }
}

/** A detached copy of `entity.witherSkullProjectile`, present only when the source entity has one. */
const copiedWitherSkullProjectile = (entity: RenderEntity): Pick<RenderEntity, 'witherSkullProjectile'> => {
  const { witherSkullProjectile } = entity
  if (typeof witherSkullProjectile === 'undefined') {
    return {}
  }
  return {
    witherSkullProjectile: {
      ...witherSkullProjectile,
      direction: { ...witherSkullProjectile.direction },
      origin: { ...witherSkullProjectile.origin },
    },
  }
}

const copiedEndermanState = (entity: RenderEntity): Pick<RenderEntity, 'endermanState'> => {
  if (entity.endermanState === undefined) {
    return {}
  }
  return { endermanState: { ...entity.endermanState } }
}

const copyEntity = (entity: RenderEntity): RenderEntity => ({
  feetPosition: { ...entity.feetPosition },
  id: entity.id,
  kind: entity.kind,
  ...copiedItemId(entity),
  ...copiedCategory(entity),
  ...copiedFacingRadians(entity),
  ...copiedEntityFrameFields(entity),
  ...copiedAnimation(entity),
  ...copiedEndermanState(entity),
  ...copiedWitherState(entity),
  ...copiedWitherSkullProjectile(entity),
})

type IncomingEntityPlans = Readonly<{
  readonly desired: Map<string, PlannedEntity>
  readonly diagnostics: ReadonlyArray<WorldRendererEntityModelDiagnostic>
}>

const appendIncomingEntityPlan = (
  id: EntityRenderIdentifier,
  entity: RenderEntity,
  desired: Map<string, PlannedEntity>,
  diagnostics: Array<WorldRendererEntityModelDiagnostic>,
  itemIconsAvailable: boolean,
): Result.Result<void, Schema.SchemaError> => {
  const visual = planEntityVisual(entity, itemIconsAvailable)
  if (Result.isFailure(visual)) {
    if (Schema.isSchemaError(visual.failure)) {
      return Result.fail(visual.failure)
    }
    diagnostics.push({ entityId: id, issue: visual.failure })
  } else {
    desired.set(id, { entity, visual: visual.success })
  }
  return Result.succeed(undefined)
}

const planIncomingEntities = (
  incoming: ReadonlyArray<RenderEntity>,
  itemIconsAvailable: boolean,
): Result.Result<IncomingEntityPlans, Schema.SchemaError> => {
  const incomingById = new Map<EntityRenderIdentifier, RenderEntity>(
    incoming.map((entity): readonly [EntityRenderIdentifier, RenderEntity] => [entity.id, copyEntity(entity)]),
  )
  const desired = new Map<string, PlannedEntity>()
  const diagnostics: Array<WorldRendererEntityModelDiagnostic> = []
  for (const [id, entity] of incomingById) {
    const result = appendIncomingEntityPlan(id, entity, desired, diagnostics, itemIconsAvailable)
    if (Result.isFailure(result)) {
      return Result.fail(result.failure)
    }
  }
  return Result.succeed({ desired, diagnostics })
}

/**
 * Build a renderer on a canvas.
 *
 * `three` is the namespace, supplied by the HOST — see
 * `application/three-surface.ts` on why this repository does not import it. In
 * a browser the call is `makeWorldRenderer(THREE, canvas, viewport)`.
 *
 * ACQUIRING THE CONTEXT IS THIS CALL. `new WebGLRenderer({ canvas })` creates a
 * WebGL2 context on the element, which is what makes
 * `canvas.getContext('webgl2')` non-null for anybody who asks afterwards —
 * a browser returns the existing context for a matching type rather than a
 * second one. mc-compose's smoke test #1 asks exactly that question.
 *
 * The parameters passed to it are transcribed from ts-minecraft
 * `packages/rendering/infrastructure/renderer/renderer-service.ts:12-18`:
 * `antialias: false` (post-processing does SMAA instead — plan.md §3.9 and
 * `domain/post-processing.ts`), `stencil: false` (nothing uses a stencil
 * buffer), `powerPreference: 'high-performance'`, and
 * `failIfMajorPerformanceCaveat: false` — which is the one that matters for
 * this project's own test harness: SwiftShader IS a major performance caveat,
 * and `true` would refuse to create a context under Playwright.
 *
 * It is an `Effect` rather than a plain function because it is an acquisition
 * with a `dispose`, and because `makeRenderFrameState` established the rule in
 * `stages/registration.ts`: plan.md §3.8 records app-scope singletons among the
 * reference's worst bug sources, and a renderer is the component most likely to
 * be started twice.
 */
export const makeWorldRenderer = <
  TCanvas,
  TGeometry extends ThreeBufferGeometry,
  TMaterial extends ThreeMaterial,
  /**
   * The material the renderer ACTUALLY MESHES WITH, which is `TMaterial` unless
   * a factory supplies something else. Defaulted, so every existing call site
   * is unchanged and infers it from `MeshBasicMaterial` exactly as before.
   */
  TUsedMaterial extends ThreeMaterial = TMaterial,
  TEntityMaterial extends ThreeMaterial = TMaterial,
  TItemIconTexture extends ThreeMaterialTexture<TMaterial> = ThreeMaterialTexture<TMaterial>,
>(
  three: Omit<ThreeSurface<TCanvas, TGeometry, TMaterial>, 'Mesh'> & {
    readonly Mesh: new (
      geometry: TGeometry,
      material: TUsedMaterial | TMaterial | TEntityMaterial,
    ) => TransformableThreeMesh
  },
  canvas: TCanvas,
  viewport: Viewport,
  options: WorldRendererOptions<TUsedMaterial, TEntityMaterial, TItemIconTexture> = {},
): Effect.Effect<WorldRenderer, Schema.SchemaError> => {
  /**
   * ONE shared material per render layer across every chunk, which is a draw-call decision and not a
   * tidiness one. ts-minecraft
   * `packages/rendering/infrastructure/meshing/chunk-mesh-geometry.ts:38`
   * lists "Single shared MeshLambertMaterial (atlas texture) across ALL
   * opaque chunks" first among its draw-call reduction techniques.
   *
   * `MeshBasicMaterial` and not Lambert, because Lambert needs a light and
   * there is no light in this scene — adding one would mean choosing its
   * colour, intensity and direction, and all three belong to the day/night
   * cycle that `SKY_CLEAR_COLOR` already records as unowned. Unlit means the
   * vertex colours ARE the shading, which is what makes the AO in
   * `domain/chunk-geometry.ts` the only thing visible in the mesh.
   *
   * `domain/material-policy.ts`'s rule does not bite here and it is worth
   * saying why: `requiresForceSinglePass` fires on shared + two-pass + (cutout or flat),
   * and this material is shared but neither transparent nor a cutout. The
   * water material, when it exists, is the one that will need the audit.
   */
  const createChunkMaterials = () => {
    const opaque = options.material?.() ??
      new three.MeshBasicMaterial({
        vertexColors: true,
        wireframe: options.wireframe ?? false,
      })
    return {
      cutout: options.cutoutMaterial?.() ?? opaque,
      opaque,
      transparent: options.transparentMaterial?.() ?? opaque,
    }
  }

  return Effect.gen(function* buildRenderer() {
    const { weatherOptions, ...settings } = yield* Effect.fromResult(resolveWorldRendererSettings(options, viewport))

    /**
     * The GPU-owning surface: a sized, cleared renderer plus the scene and
     * camera it draws, the host's optional post-processing compositor, and
     * the settings they were built from.
     */
    const createRendererSurface = (): {
      readonly renderer: ThreeWebGLRenderer
      readonly materials: ReturnType<typeof createChunkMaterials>
      readonly scene: ThreeScene
      readonly camera: ThreePerspectiveCamera
      readonly postProcessing: PostProcessingRenderer | undefined
      readonly fovDegrees: number
      readonly nearPlane: number
      readonly farPlane: number
      readonly weatherCapacity: number
      readonly initialAspect: number
    } => {
      const renderer: ThreeWebGLRenderer = new three.WebGLRenderer({
        antialias: false,
        canvas,
        failIfMajorPerformanceCaveat: false,
        powerPreference: 'high-performance',
        stencil: false,
      })
      renderer.setSize(viewport.width, viewport.height, UPDATE_CANVAS_STYLE)
      const { initialEnvironment } = settings
      renderer.setClearColor(options.clearColor ?? initialEnvironment.skyColor, SKY_CLEAR_ALPHA)
      options.applyMaterialEnvironment?.(initialEnvironment)
      const scene: ThreeScene = new three.Scene()
      const camera: ThreePerspectiveCamera = new three.PerspectiveCamera(
        settings.fovDegrees,
        settings.initialAspect,
        settings.nearPlane,
        settings.farPlane,
      )
      scene.add(camera)
      const postProcessing = options.postProcessing?.({ camera, renderer, scene, viewport })
      return { ...settings, camera, materials: createChunkMaterials(), postProcessing, renderer, scene }
    }

    const { fovDegrees, nearPlane, farPlane, weatherCapacity, initialAspect, renderer, scene, camera, postProcessing, materials } =
      createRendererSurface()

    const [chunks, viewportAspect, entities, entityModelDiagnostics, framesRendered, postProcessingChain, entityAnimationTimeSecs, frameStatistics] = yield* Effect.all([
      Ref.make(new Map<ChunkKey, ChunkEntry<TGeometry>>()),
      Ref.make(initialAspect),
      Ref.make(new Map<string, EntityEntry>()),
      Ref.make<ReadonlyArray<WorldRendererEntityModelDiagnostic>>([]),
      Ref.make(INITIAL_FRAMES_RENDERED),
      Ref.make<ReadonlyArray<PostProcessingStep>>([]),
      Ref.make(INITIAL_ENTITY_ANIMATION_TIME_SECONDS),
      Ref.make<FrameStatistics | undefined>(undefined),
    ])
    const regionState: {
      camera: MirroredCameraState | undefined
      fovScaleActive: boolean
      observeUploads: boolean
      regions: Map<string, Region<TGeometry>>
      uploads: Set<UploadTracker>
    } = { camera: undefined, fovScaleActive: false, observeUploads: false, regions: new Map(), uploads: new Set() }
    const entityAssets: {
      readonly entityGeometries: Map<string, TGeometry>
      entityMaterial: TEntityMaterial | TMaterial | null
      readonly itemIconGeometries: Map<string, TGeometry>
      itemIconMaterial: TMaterial | null
    } = {
      entityGeometries: new Map<string, TGeometry>(),
      entityMaterial: null,
      itemIconGeometries: new Map<string, TGeometry>(),
      itemIconMaterial: null,
    }
    /**
     * Every operation `makeWorldRenderer` needs, bundled as one namespace
     * rather than ~20 separate closures: each still does one small thing and
     * calls its neighbours by name (`ops.xxx`, resolved only when a method
     * actually runs, never while this object is being built), but the
     * bundling is what keeps this acquisition function itself a short
     * allocate-refs-then-return body instead of a wall of declarations.
     */
    const ops = {
      applyCameraFov: (): Result.Result<number, FovError> => {
        const scale = options.readFovScale?.()
        if (scale === undefined && !regionState.fovScaleActive) { return Result.succeed(fovDegrees) }
        const result = applyValidatedFovScale(camera, fovDegrees, scale ?? DEFAULT_FOV_SCALE)
        if (Result.isSuccess(result)) { regionState.fovScaleActive = scale !== undefined && scale !== DEFAULT_FOV_SCALE }
        return result
      },
      applyCameraPose: (mirrored: MirroredCameraState): Result.Result<number, FovError> => {
        const fov = ops.applyCameraFov()
        if (Result.isFailure(fov)) { return Result.fail(fov.failure) }
        camera.position.set(mirrored.position.x, mirrored.position.y, mirrored.position.z)
        /* The copy, in the one direction that is allowed. `rotation.order` is
           pinned to 'YXZ' by the surface's type, so a mirror that changed the
           order would not compile — see `domain/camera-mirror.ts` on why the
           order is load-bearing. */
        camera.rotation.set(
          mirrored.rotation.x,
          mirrored.rotation.y,
          mirrored.rotation.z,
          mirrored.rotation.order,
        )
        return fov
      },

      applyChunkUpdate: (next: Map<ChunkKey, ChunkEntry<TGeometry>>, update: ChunkGeometryUpdate): void => {
        const { key } = update
        const previous = next.get(key)
        if (previous) {
          ops.releaseChunk(previous)
        }
        next.set(key, ops.buildChunkEntry(update))
      },

      applyEntityPartTransform: (
        mesh: TransformableThreeMesh,
        visual: EntityVisualPlan,
        part: EntityVisualPartPlan,
        entity: RenderEntity,
      ): void => {
        applyEntityPartPosition(mesh, visual, part)
        applyEntityPartScale(mesh, part)
        const [facingPitch, facingYaw] = entityPartPitchAndYaw(part, entity, visual.facingRadians)
        const [rotationX, rotationY, rotationZ] = part.rotation
        mesh.rotation.set(
          rotationX + facingPitch,
          rotationY + facingYaw,
          rotationZ,
          'YXZ',
        )
      },

      attachChunkGeometryAttributes: (geometry: TGeometry, buffers: ChunkLayerBuffers): void => {
        geometry.setAttribute(
          'position',
          new three.BufferAttribute(buffers.positions, POSITION_COMPONENTS, false),
        )
        geometry.setAttribute(
          'normal',
          new three.BufferAttribute(buffers.normals, NORMAL_COMPONENTS, false),
        )
        // `normalized: true` — the colours are 0-255 bytes and the shader wants
        // 0-1. ts-minecraft `chunk-mesh-geometry.ts:56` passes `true` here and
        // `false` on every other attribute, which is the same distinction.
        geometry.setAttribute('color', new three.BufferAttribute(buffers.colors, COLOR_COMPONENTS, true))
        geometry.setAttribute('uv', new three.BufferAttribute(buffers.uvs, UV_COMPONENTS, false))
        geometry.setAttribute('fluidDirection', new three.BufferAttribute(buffers.fluidDirections, FLUID_DIRECTION_COMPONENTS, false))
        geometry.setAttribute('fluidFalling', new three.BufferAttribute(buffers.fluidFalling, FLUID_FALLING_COMPONENTS, false))
        if (buffers.waterSurfaceFlags !== undefined) {
          geometry.setAttribute(
            'waterSurface',
            new three.BufferAttribute(buffers.waterSurfaceFlags, WATER_SURFACE_COMPONENTS, false),
          )
        }
        /* UPLOADED ON BOTH PATHS, though only the shader reads it. An unused
           attribute costs one buffer per chunk; a MISSING one costs a world drawn
           entirely from atlas tile 0, because GL supplies 0 for an attribute no
           buffer is bound to and reports nothing. The name comes from
           `CHUNK_SHADER_ATTRIBUTES` rather than a literal so the two cannot drift
           — `test/chunk-shader-geometry.test.ts` asserts that they have not. */
        geometry.setAttribute(
          CHUNK_SHADER_ATTRIBUTES.tileIndex,
          new three.BufferAttribute(buffers.tileIndices, TILE_INDEX_COMPONENTS, false),
        )
        geometry.setAttribute(
          CHUNK_SHADER_ATTRIBUTES.animationKind,
          new three.BufferAttribute(buffers.animationKinds, ANIMATION_KIND_COMPONENTS, false),
        )
      },

      buildChunkEntry: (update: ChunkGeometryUpdate): ChunkEntry<TGeometry> => {
        const transparentBuffers = combineTransparentLayers(
          update.transparentSolidBuffers,
          update.waterBuffers,
        )
        // Three sorts chunk meshes back-to-front; the shared index sort interleaves their faces.
        const layers: Array<ChunkLayerDefinition<TMaterial | TUsedMaterial>> = []
        if (decodeChunkKey(update.key) === undefined) {
          layers.push(
            { buffers: update.buffers, material: materials.opaque, sortTransparent: false },
            { buffers: update.cutoutBuffers, material: materials.cutout, sortTransparent: false },
          )
        }
        layers.push({ buffers: transparentBuffers, material: materials.transparent, sortTransparent: true })
        const renderedLayers = layers.flatMap((layer) => {
          const rendered = ops.buildChunkLayer(layer)
          if (rendered === undefined) {
            return []
          }
          return [rendered]
        })
        const transparentLayer = renderedLayers.find((layer) => layer.transparentSort !== undefined)
        const bounds = renderedLayers.reduce<AxisAlignedBounds | undefined>(
          (current, layer) => combineBounds(current, layer.bounds),
          undefined,
        )
        return {
          bounds: combineBounds(bounds, ops.chunkLayerBounds([update.buffers, update.cutoutBuffers])),
          geometries: renderedLayers.map(({ geometry }) => geometry),
          layers: renderedLayers,
          meshes: renderedLayers.map(({ mesh }) => mesh),
          region: regionState.regions.get(regionLocation(update.key)?.key ?? ''),
          regionKey: regionLocation(update.key)?.key,
          transparentMesh: transparentLayer?.mesh,
          transparentSort: transparentLayer?.transparentSort,
          update,
        }
      },

      buildChunkLayer: (
        layer: ChunkLayerDefinition<TMaterial | TUsedMaterial>,
      ): RenderedChunkLayer<TGeometry> | undefined => {
        const { buffers, material, sortTransparent } = layer
        if (buffers === undefined || buffers.indexCount === EMPTY_INDEX_COUNT) {
          return undefined
        }
        return ops.buildNonEmptyChunkLayer(buffers, material, sortTransparent)
      },

      buildEntity: (entity: RenderEntity, visual: EntityVisualPlan): EntityEntry => {
        const brightnessFactor = entityBrightnessFactor(entity, ops.entityFrameState.sunIntensity)
        const parts = visual.parts.map((part): EntityPartEntry => {
          if ('iconUv' in part) {
            return ops.buildEntityPartEntry(
              entity,
              visual,
              part,
              part.iconUv,
              ops.buildItemIconGeometry(part.iconUv),
              ops.getItemIconMaterial(),
            )
          }
          const geometry = ops.buildEntityGeometry(entity.kind, part.color, brightnessFactor, visual.textureCoordinates)
          const mesh = new three.Mesh(geometry, ops.getEntityMaterial())
          ops.applyEntityPartTransform(mesh, visual, part, entity)
          scene.add(mesh)
          return { brightnessFactor, color: part.color, geometry, iconUv: undefined, id: part.id, mesh }
        })
        return { entity, parts, visual }
      },
      buildEntityCubeGeometry: (
        color: readonly [number, number, number],
        brightnessFactor: number,
        textureCoordinates: EntityVisualPlan['textureCoordinates'],
      ): TGeometry => {
        const buffers = unitCubeBuffers(color, brightnessFactor, textureCoordinates)
        const geometry = new three.BufferGeometry()
        geometry.setAttribute(
          'position',
          new three.BufferAttribute(buffers.positions, POSITION_COMPONENTS, false),
        )
        geometry.setAttribute(
          'color',
          new three.BufferAttribute(buffers.colors, COLOR_COMPONENTS, true),
        )
        geometry.setAttribute('normal', new three.BufferAttribute(buffers.normals, POSITION_COMPONENTS, false))
        geometry.setAttribute('uv', new three.BufferAttribute(buffers.uvs, ENTITY_UV_COMPONENTS, false))
        geometry.setIndex(new three.BufferAttribute(buffers.indices, INDEX_ITEM_SIZE, false))
        geometry.computeBoundingSphere()
        return geometry
      },

      buildEntityGeometry: (
        kind: string,
        color: readonly [number, number, number],
        brightnessFactor: number,
        textureCoordinates: EntityVisualPlan['textureCoordinates'],
      ): TGeometry => {
        const key = entityGeometryKey(kind, color, brightnessFactor)
        const cached = entityAssets.entityGeometries.get(key)
        if (cached) {return cached}
        const geometry = ops.buildEntityCubeGeometry(color, brightnessFactor, textureCoordinates)
        entityAssets.entityGeometries.set(key, geometry)
        return geometry
      },

      buildEntityPartEntry: (
        entity: RenderEntity,
        visual: EntityVisualPlan,
        part: EntityVisualPartPlan,
        iconUv: TileUvBounds | undefined,
        geometry: TGeometry,
        material: TMaterial,
      ): EntityPartEntry => {
        const mesh = new three.Mesh(geometry, material)
        ops.applyEntityPartTransform(mesh, visual, part, entity)
        scene.add(mesh)
        return { brightnessFactor: FULL_ENTITY_BRIGHTNESS_FACTOR, color: part.color, geometry, iconUv, id: part.id, mesh }
      },

      buildGeometry: (
        buffers: ChunkLayerBuffers,
        upload: UploadTracker | undefined,
        indexAttribute?: ThreeDynamicBufferAttribute,
      ): TGeometry => {
        const geometry = new three.BufferGeometry()
        ops.attachChunkGeometryAttributes(geometry, buffers)
        const index = indexAttribute ?? new three.BufferAttribute(buffers.indices, INDEX_ITEM_SIZE, false)
        upload?.watch(index)
        geometry.setIndex(index)
        /* Before the first render, not lazily. See `ThreeBufferGeometry`: three
           computes this on demand and warns on an empty position attribute, and
           an empty chunk is the normal case at the edge of the loaded world. */
        geometry.computeBoundingSphere()
        return geometry
      },

      buildItemIconGeometry: (bounds: TileUvBounds): TGeometry => {
        const key = [bounds.u0, bounds.v0, bounds.u1, bounds.v1].join(',')
        const cached = entityAssets.itemIconGeometries.get(key)
        if (cached) {return cached}
        const geometry = ops.createItemIconGeometry(bounds)
        entityAssets.itemIconGeometries.set(key, geometry)
        return geometry
      },

      buildNonEmptyChunkLayer: (
        buffers: ChunkLayerBuffers,
        material: TMaterial | TUsedMaterial,
        sortTransparent: boolean,
      ): RenderedChunkLayer<TGeometry> => {
        const upload = ops.makeUploadTracker()
        if (upload !== undefined && 'wireframe' in material && material.wireframe === true) { upload.unobservable() }
        const sortState = createTransparentSortState(
          buffers,
          sortTransparent,
          upload,
          (indices) => new three.BufferAttribute(indices, INDEX_ITEM_SIZE, false),
        )
        const geometry = ops.buildGeometry(buffers, upload, sortState?.indexAttribute)
        const { bounds, mesh } = addChunkMesh(
          geometry,
          material,
          buffers.positions,
          (layerGeometry, layerMaterial) => new three.Mesh(layerGeometry, layerMaterial),
          scene,
        )
        return { bounds, geometry, mesh, transparentSort: sortStateForBounds(sortState, bounds), upload }
      },

      chunkLayerBounds: (parts: ReadonlyArray<ChunkGeometryBuffers | undefined>): AxisAlignedBounds | undefined =>
        parts.reduce<AxisAlignedBounds | undefined>((bounds, part) => {
          if (part === undefined || part.indexCount === EMPTY_INDEX_COUNT) {
            return bounds
          }
          return combineBounds(bounds, boundsFromPositions(part.positions))
        }, undefined),

      createItemIconGeometry: (bounds: TileUvBounds): TGeometry => {
        const buffers = itemIconBuffers(bounds)
        const geometry = new three.BufferGeometry()
        geometry.setAttribute(
          'position',
          new three.BufferAttribute(buffers.positions, POSITION_COMPONENTS, false),
        )
        geometry.setAttribute('normal', new three.BufferAttribute(buffers.normals, POSITION_COMPONENTS, false))
        geometry.setAttribute(
          'uv',
          new three.BufferAttribute(buffers.uvs, ITEM_ICON_UV_COMPONENTS, false),
        )
        geometry.setIndex(new three.BufferAttribute(buffers.indices, INDEX_ITEM_SIZE, false))
        geometry.computeBoundingSphere()
        return geometry
      },

      disableUploadObservation: (): void => {
        if (typeof canvas === 'object' && canvas !== null && 'removeEventListener' in canvas && typeof canvas.removeEventListener === 'function') {
          canvas.removeEventListener('webglcontextlost', ops.onUploadContextLost)
        }
        regionState.uploads.clear()
      },

      disposeChunksAndEntities: (
        currentChunks: ReadonlyMap<ChunkKey, ChunkEntry<TGeometry>>,
        currentEntities: ReadonlyMap<string, EntityEntry>,
      ): void => {
        for (const entry of currentChunks.values()) {
          ops.releaseChunk(entry)
        }
        for (const entry of currentEntities.values()) {
          ops.releaseEntity(entry)
        }
        for (const geometry of entityAssets.entityGeometries.values()) {geometry.dispose()}
        entityAssets.entityGeometries.clear()
        for (const geometry of entityAssets.itemIconGeometries.values()) {geometry.dispose()}
        entityAssets.itemIconGeometries.clear()
      },

      disposeSharedMaterials: (): void => {
        entityAssets.entityMaterial?.dispose()
        entityAssets.entityMaterial = null
        entityAssets.itemIconMaterial?.dispose()
        entityAssets.itemIconMaterial = null
        for (const sharedMaterial of new Set([
          materials.opaque,
          materials.cutout,
          materials.transparent,
        ])) {
          sharedMaterial.dispose()
        }
        renderer.dispose()
      },

      disposeUnusedLitEntityGeometries: (currentEntities: ReadonlyMap<string, EntityEntry>): void => {
        const usedGeometries = new Set(
          [...currentEntities.values()].flatMap((entry) => entry.parts.map(({ geometry }) => geometry)),
        )
        for (const [key, geometry] of entityAssets.entityGeometries) {
          if (key.includes(ENTITY_LIGHT_GEOMETRY_SEPARATOR) && !usedGeometries.has(geometry)) {
            geometry.dispose()
            entityAssets.entityGeometries.delete(key)
          }
        }
      },

      enableUploadObservation: (): void => {
        if (regionState.observeUploads) { return }
        regionState.observeUploads = true
        if (typeof canvas === 'object' && canvas !== null && 'addEventListener' in canvas && typeof canvas.addEventListener === 'function') {
          canvas.addEventListener('webglcontextlost', ops.onUploadContextLost)
        }
      },

      entityFrameState: {
        dimension: options.dimension ?? DEFAULT_DIMENSION,
        sunIntensity: settings.initialEnvironment.sunIntensity,
      },

      entitySync: (() => {
        const syncEntities = (input: unknown): Effect.Effect<void, Schema.SchemaError> =>
          Effect.gen(function* reconcileEntities() {
            const incoming = yield* Effect.fromResult(decodeRenderEntities(input))
            const { desired, diagnostics } = yield* Effect.fromResult(planIncomingEntities(incoming, options.itemIconAtlasTexture !== undefined))
            yield* Ref.update(entities, (current) => {
              const next = new Map<string, EntityEntry>()
              const context: ReconcileContext = { current, next }
              for (const [id, planned] of desired) {
                ops.reconcileEntity(context, id, planned.entity, planned.visual)
              }
              ops.releaseStaleEntities(current, desired)
              ops.disposeUnusedLitEntityGeometries(next)
              return next
            })
            yield* Ref.set(entityModelDiagnostics, diagnostics)
          })
        const syncEntityFrame = (
          input: unknown,
        ): Effect.Effect<void, Schema.SchemaError | AnimationClockInputError> =>
          Effect.gen(function* reconcileEntityFrame() {
            const { frame } = yield* Effect.fromResult(sampleEntityRenderFrame(input))
            const incoming = frame.entities
              .filter(({ position }) => position.dimension === ops.entityFrameState.dimension)
              .map((entity): RenderEntity => ({
                animation: {
                  attackProgress: entity.attackProgress,
                  deathProgress: entity.deathProgress,
                  hurtProgress: entity.hurtProgress,
                  phaseRadians: entity.walkPhaseRadians,
                  state: entityAnimationStateFor(entity.walkAmount),
                  walkAmount: entity.walkAmount,
                },
                blockLight: entity.blockLight,
                bodyYawRadians: entity.bodyYawRadians,
                dimension: entity.position.dimension,
                feetPosition: {
                  x: entity.position.x,
                  y: entity.position.y,
                  z: entity.position.z,
                },
                headYawRadians: entity.headYawRadians,
                id: entity.id,
                kind: entity.kind,
                pitchRadians: entity.pitchRadians,
                skyLight: entity.skyLight,
              }))
            yield* syncEntities(incoming)
          })
        return { syncEntities, syncEntityFrame }
      })(),

      faceItemIconBillboards: (
        currentEntities: ReadonlyMap<string, EntityEntry>,
        cameraYawRadians: number,
        animationTime: number,
      ): void => {
        for (const entry of currentEntities.values()) {
          for (const part of entry.parts) {
            if (part.iconUv !== undefined) {
              const spinRadians = animationTime * DROPPED_ITEM_SPIN_RADIANS_PER_SECOND
              const bobOffset = Math.sin(animationTime * DROPPED_ITEM_BOB_RADIANS_PER_SECOND) *
                DROPPED_ITEM_BOB_AMPLITUDE
              part.mesh.position.set(
                entry.entity.feetPosition.x,
                entry.entity.feetPosition.y + ITEM_ICON_CENTER_Y + bobOffset,
                entry.entity.feetPosition.z,
              )
              part.mesh.rotation.set(ITEM_ROTATION_X, cameraYawRadians, spinRadians, 'YXZ')
            }
          }
        }
      },

      getEntityMaterial: (): TEntityMaterial | TMaterial => {
        entityAssets.entityMaterial ??= options.entityMaterial?.() ??
          new three.MeshBasicMaterial({ vertexColors: true, wireframe: false })
        return entityAssets.entityMaterial
      },

      getItemIconMaterial: (): TMaterial => {
        entityAssets.itemIconMaterial ??= new three.MeshBasicMaterial({
          depthWrite: false,
          forceSinglePass: true,
          map: options.itemIconAtlasTexture ?? null,
          side: ITEM_ICON_MATERIAL_SIDE,
          transparent: true,
          vertexColors: false,
          wireframe: false,
        })
        return entityAssets.itemIconMaterial
      },

      makeUploadTracker: (): UploadTracker | undefined => {
        if (!regionState.observeUploads) { return undefined }
        const tracker = makeUploadTracker()
        regionState.uploads.add(tracker)
        return tracker
      },

      markRegionDirty: (key: ChunkKey, dirty: Map<string, Region<TGeometry>>): void => {
        const location = regionLocation(key)
        if (location !== undefined) {
          let region = regionState.regions.get(location.key)
          if (region === undefined) {
            region = { keys: new Map(), layers: [], mask: EMPTY_INDEX_COUNT }
            regionState.regions.set(location.key, region)
          }
          region.keys.set(key, location.bit)
          dirty.set(location.key, region)
        }
      },

      onUploadContextLost: (): void => {
        for (const tracker of regionState.uploads) { tracker.reset() }
      },

      rebuildDirtyRegions: (keys: ReadonlyMap<string, Region<TGeometry>>, current: ReadonlyMap<ChunkKey, ChunkEntry<TGeometry>>): void => {
        for (const [key, region] of keys) {
          ops.rebuildRegion(key, region, current, ops.regionMask(region, regionState.camera))
        }
      },

      rebuildRegion: (key: string, region: Region<TGeometry>, current: ReadonlyMap<ChunkKey, ChunkEntry<TGeometry>>, mask: number): void => {
        const entries = [...region.keys].flatMap(([chunkKey, bit]) => {
          const entry = current.get(chunkKey)
          if (entry === undefined || (mask & bit) === EMPTY_INDEX_COUNT) {
            return []
          }
          return [entry]
        })
        const layers = [
          ...ops.splitRegionBuffers(entries.map((entry) => entry.update.buffers))
            .flatMap((parts) => ops.renderRegionLayer(parts, materials.opaque)),
          ...ops.splitRegionBuffers(entries.map((entry) => entry.update.cutoutBuffers))
            .flatMap((parts) => ops.renderRegionLayer(parts, materials.cutout)),
        ]
        ops.releaseRegionLayers(region.layers)
        region.layers = layers
        region.mask = mask
        if (region.keys.size === EMPTY_INDEX_COUNT) {
          regionState.regions.delete(key)
        }
      },

      reconcileEntity: (context: ReconcileContext, id: string, entity: RenderEntity, visual: EntityVisualPlan): void => {
        const { current, next } = context
        const previous = current.get(id)
        if (previous && previous.entity.kind === entity.kind && previous.entity.category === entity.category) {
          next.set(id, ops.updateEntity(previous, entity, visual))
          return
        }
        if (previous) {
          ops.releaseEntity(previous)
        }
        next.set(id, ops.buildEntity(entity, visual))
      },

      regionMask: (region: Region<TGeometry>, mirrored: MirroredCameraState | undefined): number => {
        let mask = EMPTY_INDEX_COUNT
        for (const [key, bit] of region.keys) {
          if (mirrored === undefined) {
            mask |= bit
          } else {
            const visible = distanceVisibility(key, mirrored.position, options.renderDistance)
            if (Result.isSuccess(visible) && visible.success) {
              mask |= bit
            }
          }
        }
        return mask
      },

      releaseChunk: (entry: ChunkEntry<TGeometry>): void => {
        for (const layer of entry.layers) {
          if (layer.upload !== undefined) { regionState.uploads.delete(layer.upload) }
        }
        for (const mesh of entry.meshes) {
          scene.remove(mesh)
        }
        for (const geometry of entry.geometries) {
          geometry.dispose()
        }
      },

      releaseEntity: (entry: EntityEntry): void => {
        for (const part of entry.parts) {scene.remove(part.mesh)}
      },

      releaseRegionLayers: (layers: ReadonlyArray<RenderedChunkLayer<TGeometry>>): void => {
        for (const layer of layers) {
          if (layer.upload !== undefined) { regionState.uploads.delete(layer.upload) }
          scene.remove(layer.mesh)
          layer.geometry.dispose()
        }
      },

      releaseStaleEntities: (
        current: ReadonlyMap<string, EntityEntry>,
        desired: ReadonlyMap<string, PlannedEntity>,
      ): void => {
        for (const [id, entry] of current) {
          if (!desired.has(id)) {
            ops.releaseEntity(entry)
          }
        }
      },

      removeFromRegion: (
        key: ChunkKey,
        regionKey: string | undefined,
        region: Region<TGeometry> | undefined,
        current: ReadonlyMap<ChunkKey, ChunkEntry<TGeometry>>,
      ): void => {
        if (regionKey !== undefined && region !== undefined) {
          region.keys.delete(key)
          ops.rebuildRegion(regionKey, region, current, ops.regionMask(region, regionState.camera))
        }
      },

      renderFrame: (chain: ReadonlyArray<PostProcessingStep>): void => {
        if (postProcessing) {
          postProcessing.render(chain)
        } else {
          renderer.render(scene, camera)
        }
      },

      renderRegionLayer: (
        parts: ReadonlyArray<ChunkGeometryBuffers>,
        material: TMaterial | TUsedMaterial,
      ): Array<RenderedChunkLayer<TGeometry>> => {
        const buffers = combineChunkGeometry(...parts)
        const rendered = ops.buildNonEmptyChunkLayer(buffers, material, false)
        const bounds = ops.chunkLayerBounds(parts)
        rendered.mesh.visible = Boolean(bounds)
        return [{ ...rendered, bounds, sources: parts }]
      },

      setChunks: (updates: ReadonlyArray<ChunkGeometryUpdate>): Effect.Effect<void> => {
        if (updates.length === EMPTY_UPDATE_COUNT) {
          return Effect.void
        }
        return Ref.update(chunks, (current) => {
          const next = new Map(current)
          const dirty = new Map<string, Region<TGeometry>>()
          for (const update of updates) {
            ops.markRegionDirty(update.key, dirty)
            ops.applyChunkUpdate(next, update)
          }
          ops.rebuildDirtyRegions(dirty, next)
          return next
        })
      },

      setEnvironment: (environment: RenderEnvironmentPlan) =>
        Effect.gen(function* applyEnvironmentToEntities() {
          renderer.setClearColor(environment.skyColor, SKY_CLEAR_ALPHA)
          options.applyMaterialEnvironment?.(environment)
          ops.entityFrameState.sunIntensity = environment.sunIntensity
          yield* Ref.update(entities, (current) => {
            const next = new Map<string, EntityEntry>()
            for (const [id, entry] of current) {
              next.set(id, ops.updateEntity(entry, entry.entity, entry.visual))
            }
            ops.disposeUnusedLitEntityGeometries(next)
            return next
          })
        }),

      splitRegionBuffers: (parts: ReadonlyArray<ChunkGeometryBuffers | undefined>): Array<Array<ChunkGeometryBuffers>> =>
        parts.reduce<Array<Array<ChunkGeometryBuffers>>>((groups, part) => {
          if (part !== undefined && part.indexCount !== EMPTY_INDEX_COUNT) {
            let group = groups.at(-INDEX_ITEM_SIZE)
            const count = group?.reduce((sum, item) => sum + item.vertexCount, EMPTY_INDEX_COUNT) ?? EMPTY_INDEX_COUNT
            if (group === undefined || count + part.vertexCount > MAX_INDEXABLE_VERTICES) {
              group = []
              groups.push(group)
            }
            group.push(part)
          }
          return groups
        }, []),

      updateChunkVisibility: (
        currentChunks: ReadonlyMap<ChunkKey, ChunkEntry<TGeometry>>,
        frustum: ReturnType<typeof preparePerspectiveFrustum>,
        mirrored: MirroredCameraState,
      ): Result.Result<FrameStatistics, RenderDistanceCullingError | Schema.SchemaError> => {
        const { renderDistance } = options
        let visibleChunks = 0
        for (const [key, entry] of currentChunks) {
          const visible = updateOneChunkVisibility({ entry, frustum, key, mirrored, renderDistance })
          if (Result.isFailure(visible)) { return Result.fail(visible.failure) }
          if (visible.success) { visibleChunks += CHUNK_COUNT_STEP }
        }
        ops.updateRegionVisibility(currentChunks, frustum, mirrored)
        return Schema.decodeUnknownResult(FrameStatisticsSchema)({ totalChunks: currentChunks.size, visibleChunks })
      },

      updateEntity: (entry: EntityEntry, entity: RenderEntity, visual: EntityVisualPlan): EntityEntry => {
        const plans = visual.parts
        const brightnessFactor = entityBrightnessFactor(entity, ops.entityFrameState.sunIntensity)
        const matchingParts = matchingEntityParts(entry, plans, brightnessFactor)
        if (matchingParts === undefined) {
          ops.releaseEntity(entry)
          return ops.buildEntity(entity, visual)
        }
        for (const [part, plan] of matchingParts) {
          ops.applyEntityPartTransform(part.mesh, visual, plan, entity)
        }
        return { ...entry, entity, visual }
      },

      updateRegionVisibility: (
        current: ReadonlyMap<ChunkKey, ChunkEntry<TGeometry>>,
        frustum: ReturnType<typeof preparePerspectiveFrustum>,
        mirrored: MirroredCameraState,
      ): void => {
        for (const [key, region] of regionState.regions) {
          const mask = ops.regionMask(region, mirrored)
          if (mask !== region.mask) {
            ops.rebuildRegion(key, region, current, mask)
          }
          for (const layer of region.layers) {
            layer.mesh.visible = isBoundsVisible(layer.bounds, frustum)
          }
        }
        regionState.camera = mirrored
      },

      updateTransparentSort: (
        currentChunks: ReadonlyMap<ChunkKey, ChunkEntry<TGeometry>>,
        mirrored: MirroredCameraState,
      ): void => {
        for (const entry of currentChunks.values()) {
          if (entry.transparentMesh?.visible && entry.transparentSort !== undefined) {
            updateTransparentIndexOrder(entry.transparentSort, mirrored)
          }
        }
      },
    }

    const weather = yield* makeWeatherRenderer(
      {
        createPrecipitation: (kind) =>
          Effect.sync(() =>
            makeThreeWeatherPrecipitation({
              capacity: weatherCapacity,
              kind,
              scene,
              three,
            }),
          ),
        setEnvironment: ops.setEnvironment,
      },
      { ...weatherOptions, farPlane },
    )
    yield* weather.resize(viewport)

    return {
      attachCameraObject: (object) => Effect.sync(() => { camera.add(object) }),
      attachSceneObject: (object) => Effect.sync(() => { scene.add(object) }),
      chunkKeys: Ref.get(chunks).pipe(Effect.map((current) => [...current.keys()])),
      detachCameraObject: (object) => Effect.sync(() => { camera.remove(object) }),
      detachSceneObject: (object) => Effect.sync(() => { scene.remove(object) }),
      dispose: weather.dispose.pipe(
        Effect.andThen(
          Effect.all([
            Ref.getAndSet(chunks, new Map()),
            Ref.getAndSet(entities, new Map()),
          ]).pipe(
            Effect.map(([currentChunks, currentEntities]) => {
              ops.disableUploadObservation()
              ops.disposeChunksAndEntities(currentChunks, currentEntities)
              for (const region of regionState.regions.values()) {
                ops.releaseRegionLayers(region.layers)
              }
              regionState.regions.clear()
              scene.remove(camera)
              ops.disposeSharedMaterials()
            }),
          ),
        ),
        Effect.andThen(Effect.sync(() => postProcessing?.dispose())),
      ),
      draw: (mirrored: MirroredCameraState) =>
        Effect.gen(function* drawFrame() {
          const effectiveFov = yield* Effect.fromResult(ops.applyCameraPose(mirrored))
          yield* (options.beforeDraw?.(mirrored) ?? Effect.void)
          const [currentChunks, aspect, animationTime, currentEntities] = yield* Effect.all([
            Ref.get(chunks),
            Ref.get(viewportAspect),
            Ref.get(entityAnimationTimeSecs),
            Ref.get(entities),
          ])
          const frustum = preparePerspectiveFrustum({
            aspect,
            camera: mirrored,
            farPlane,
            nearPlane,
            verticalFovDegrees: effectiveFov,
          })
          const statistics = yield* Effect.fromResult(ops.updateChunkVisibility(currentChunks, frustum, mirrored))
          ops.updateTransparentSort(currentChunks, mirrored)
          ops.faceItemIconBillboards(currentEntities, mirrored.rotation.y, animationTime)
          const chain = yield* Ref.get(postProcessingChain)
          ops.renderFrame(chain)
          yield* Effect.all([Ref.set(frameStatistics, statistics), Ref.update(framesRendered, (drawn) => drawn + FRAME_STEP)])
        }),
      enableUploadObservation: ops.enableUploadObservation,
      entityCount: Ref.get(entities).pipe(Effect.map((current) => current.size)),
      entityModelDiagnostics: Ref.get(entityModelDiagnostics),
      entitySnapshot: Ref.get(entities).pipe(
        Effect.map((current) => [...current.values()].map(({ entity }) => copyEntity(entity))),
      ),
      frameStatistics: Ref.get(frameStatistics),
      framesRendered: Ref.get(framesRendered),
      postProcessingChain: Ref.get(postProcessingChain),
      readChunkUpload: (key) => Ref.get(chunks).pipe(Effect.map((current) => chunkUploadSnapshot(current.get(key)))),
      removeChunk: (key) =>
        Ref.update(chunks, (current) => {
          const entry = current.get(key)
          if (!entry) {
            return current
          }
          ops.releaseChunk(entry)
          const next = new Map(current)
          next.delete(key)
          ops.removeFromRegion(key, entry.regionKey, entry.region, next)
          return next
        }),
      resize: (width, height) =>
        Effect.gen(function* applyResize() {
          renderer.setSize(width, height, UPDATE_CANVAS_STYLE)
          const aspect = safeAspect({ height, width })
          camera.aspect = aspect
          /* Without this the projection matrix keeps the old aspect and the
             world stretches. three does not recompute it on assignment. */
          camera.updateProjectionMatrix()
          yield* Ref.set(viewportAspect, aspect)
          yield* weather.resize({ height, width })
          postProcessing?.resize(width, height)
        }),
      setChunk: (key, buffers) => ops.setChunks([{ buffers, key }]),
      setChunks: ops.setChunks,
      setEntityAnimationTimeSeconds: (seconds: AnimationSeconds) => Ref.set(entityAnimationTimeSecs, seconds),
      setEnvironment: ops.setEnvironment,
      setPostProcessingChain: (chain) => Ref.set(postProcessingChain, chain),
      syncEntities: ops.entitySync.syncEntities,
      syncEntityFrame: ops.entitySync.syncEntityFrame,
      weather,
    }
  })
}

export type ProductionFrame = AnimationClockInput & {
  readonly deltaSecs: DeltaTimeSecs
  readonly cameraPosition: Readonly<{ worldX: number; worldY: number; worldZ: number }>
}

const MINIMUM_PRODUCTION_FRAME_ELAPSED_SECS = 0

export const ProductionFrameElapsedSecsSchema: Schema.Codec<number> = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(MINIMUM_PRODUCTION_FRAME_ELAPSED_SECS),
)

export type ProductionFrameInputError = Readonly<{
  readonly _tag: 'ProductionFrameInputError'
  readonly operation: 'advance-frame'
  readonly reason: 'negative-elapsed-secs' | 'non-finite-elapsed-secs' | 'not-number'
}>

export const ProductionFrameInputErrorSchema: Schema.Codec<ProductionFrameInputError> = Schema.Struct({
  _tag: Schema.Literal('ProductionFrameInputError'),
  operation: Schema.Literal('advance-frame'),
  reason: Schema.Literals(['negative-elapsed-secs', 'non-finite-elapsed-secs', 'not-number']),
})

const productionFrameInputError = (reason: ProductionFrameInputError['reason']): ProductionFrameInputError => ({
  _tag: 'ProductionFrameInputError',
  operation: 'advance-frame',
  reason,
})

export const validateProductionFrameElapsedSecs = (
  elapsedSecs: unknown,
): Result.Result<MonotonicTimeSecs, ProductionFrameInputError> => {
  const decodedElapsedSecs = Schema.decodeUnknownResult(ProductionFrameElapsedSecsSchema)(elapsedSecs)
  if (Result.isSuccess(decodedElapsedSecs)) {
    return Result.succeed(MonotonicTimeSecs(decodedElapsedSecs.success))
  }

  if (typeof elapsedSecs !== 'number') {
    return Result.fail(productionFrameInputError('not-number'))
  }
  if (elapsedSecs < MINIMUM_PRODUCTION_FRAME_ELAPSED_SECS) {
    return Result.fail(productionFrameInputError('negative-elapsed-secs'))
  }
  return Result.fail(productionFrameInputError('non-finite-elapsed-secs'))
}

export type ProductionWorldRenderer<TShaderMaterial extends ThreeMaterial> = WorldRenderer & {
  readonly chunkMaterial: TShaderMaterial
  readonly waterMaterial: TShaderMaterial
  readonly waterUniforms: Record<string, ThreeUniform>
  readonly particlePool: ParticlePool
  readonly particles: ParticleSystem
  readonly advanceFrame: (frame: ProductionFrame) => Effect.Effect<void, ParticlePoolInputError | AnimationClockInputError>
}

export type ProductionWorldRendererOptions<
  TEntityMaterial extends ThreeMaterial = ThreeMaterial,
  TItemIconTexture extends ThreeTexture = ThreeTexture,
> = Omit<
  WorldRendererOptions<ThreeMaterial, TEntityMaterial, TItemIconTexture>,
  'material' | 'cutoutMaterial' | 'transparentMaterial' | 'applyMaterialEnvironment'
> & {
  readonly particles?: ParticlePoolOptions
}

/** Assemble the atlas shader, animated water and instanced particles as one owned renderer. */
export const makeProductionWorldRenderer = <
  TCanvas,
  TGeometry extends ThreeBufferGeometry,
  TMaterial extends ThreeMaterial,
  TInstancedGeometry extends ThreeInstancedBufferGeometry,
  TShaderMaterial extends ThreeMaterial,
>(
  three: ThreeShaderSurface<TCanvas, TGeometry, TMaterial, TShaderMaterial> &
    ThreeInstancedSurface<TCanvas, TGeometry, TMaterial, TInstancedGeometry> & {
      readonly Mesh: new (
        geometry: TGeometry | TInstancedGeometry,
        material: TMaterial | TShaderMaterial,
      ) => TransformableThreeMesh
    },
  canvas: TCanvas,
  viewport: Viewport,
  atlasTexture: unknown,
  options: ProductionWorldRendererOptions<TMaterial, ThreeMaterialTexture<TMaterial>> = {},
): Effect.Effect<ProductionWorldRenderer<TShaderMaterial>, ParticlePoolInputError | Schema.SchemaError> =>
  Effect.gen(function* buildProductionRenderer() {
    const particlePool = yield* Effect.fromResult(makeParticlePool(options.particles))
    const chunk = makeChunkShaderMaterial(three, atlasTexture)
    const cutout = makeChunkShaderMaterialVariant(three, atlasTexture, FULL_SUN_INTENSITY, 'cutout')
    const transparentSolid = yield* Effect.fromResult(makeTranslucentChunkMaterial({ atlasTexture, three, viewport }))
    const water = makeWaterMaterial(three, viewport)
    const particles = yield* makeParticleSystem(three, particlePool, atlasTexture)
    const { particles: _particles, ...rendererOptions } = options
    const renderer = yield* makeWorldRenderer<TCanvas, TGeometry, TMaterial, TShaderMaterial, TMaterial>(three, canvas, viewport, {
      ...rendererOptions,
      applyMaterialEnvironment: (environment) => {
        applyChunkShaderEnvironment(chunk.uniforms, environment)
        applyChunkShaderEnvironment(cutout.uniforms, environment)
        applyChunkShaderEnvironment(transparentSolid.uniforms, environment)
        const sun = water.uniforms['uSunIntensity']
        if (sun) {sun.value = environment.sunIntensity}
      },
      cutoutMaterial: () => cutout.material,
      material: () => chunk.material,
      transparentMaterial: () => transparentSolid.material,
    })
    yield* renderer.attachSceneObject(particles.mesh)

    return {
      ...renderer,
      advanceFrame: (frame) => Effect.gen(function* advanceProductionFrame() {
        const animationSecs = yield* Effect.fromResult(animationTimeSeconds(frame))
        yield* Effect.fromResult(advanceParticles(particlePool, frame.deltaSecs))
        yield* renderer.setEntityAnimationTimeSeconds(animationSecs)
        applyChunkShaderTime([chunk, cutout, transparentSolid], animationSecs)
        applyWaterFrameUniforms(water.uniforms, animationSecs, frame.cameraPosition)
        applyWaterFrameUniforms(transparentSolid.uniforms, animationSecs, frame.cameraPosition)
      }).pipe(Effect.andThen(particles.sync)),
      chunkMaterial: chunk.material,
      dispose: renderer.detachSceneObject(particles.mesh).pipe(
        Effect.andThen(renderer.dispose),
        Effect.andThen(particles.dispose),
        Effect.andThen(Effect.sync(() => water.material.dispose())),
      ),
      particlePool,
      particles,
      resize: (width, height) => renderer.resize(width, height).pipe(Effect.tap(() => Effect.sync(() => {
        const resolution = water.uniforms['uResolution']
        const transparentResolution = transparentSolid.uniforms['uResolution']
        if (resolution) {resolution.value = [width, height]}
        if (transparentResolution) {transparentResolution.value = [width, height]}
      }))),
      waterMaterial: water.material,
      waterUniforms: water.uniforms,
    }
  })
