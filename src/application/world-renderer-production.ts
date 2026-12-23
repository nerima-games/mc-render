import {
  type AnimationClockInput,
  type AnimationClockInputError,
  AnimationClockInputSchema,
  animationTimeSeconds,
} from '../domain/animation-clock.js'
import {
  CAMERA_FOV_DEGREES,
  type WorldRenderer,
  type WorldRendererOptions,
  makeWorldRenderer,
} from './world-renderer.js'
import {
  DEFAULT_DIMENSION,
  type RenderEnvironmentPlan,
} from '../domain/render-environment.js'
import { type DeltaTimeSecs, type Dimension } from '@nerima-games/mc-kernel'
import { Effect, Schema } from 'effect'
import {
  FIRST_PERSON_ARM_TEXTURE_HEIGHT,
  FIRST_PERSON_ARM_TEXTURE_WIDTH,
  type RenderPresentationTexture,
  makeFirstPersonArmTextureData,
} from './render-presentation-assets.js'
import type { FovScaleEncoded, HeldToolViewEncoded } from '../domain/held-tool-view.js'
import {
  type InteractionFrameInputEncoded,
  type InteractionRenderer,
  createInteractionRenderer,
} from './interaction-renderer.js'
import {
  ParticleDeltaSecsSchema,
  type ParticleFrameSnapshot,
  type ParticlePool,
  type ParticlePoolInputError,
  type ParticlePoolOptions,
  advanceParticles,
} from '../domain/particle-pool.js'
import { ParticleService, ParticleServiceLive, ParticleServicePoolAccess } from './particle-service.js'
import { type ParticleSystem, makeParticleSystem } from './particle-system.js'
import type {
  PresentationBasicMaterial,
  PresentationItemSize,
  PresentationMaterial,
  RenderPresentationSurface,
} from './render-presentation-surface.js'
import {
  type RendererMaterialPolicyError,
  type Viewport,
  applyChunkShaderEnvironment,
  applyWaterFrameUniforms,
  assertRendererMaterialPolicies,
  makeChunkShaderMaterial,
  makeChunkShaderMaterialVariant,
  makeTranslucentChunkMaterial,
  makeWaterMaterial,
} from './world-renderer-materials.js'
import { SKY_DAY_LENGTH_TICKS, SKY_MOON_PHASE_COUNT } from '../domain/sky-rendering.js'
import { type SkyRenderer, createSkyRenderer } from './sky-renderer.js'
import type {
  ThreeBufferGeometry,
  ThreeDynamicBufferAttribute,
  ThreeEuler,
  ThreeInstancedBufferGeometry,
  ThreeInstancedSurface,
  ThreeMaterial,
  ThreeMaterialTexture,
  ThreeMesh,
  ThreeShaderSurface,
  ThreeTexture,
  ThreeUniform,
  ThreeVector3,
} from './three-surface.js'
import { CHUNK_SHADER_UNIFORMS } from '../domain/chunk-shader.js'
import type { MirroredCameraState } from '../domain/camera-mirror.js'
import { createHeldToolRenderer } from './held-tool-renderer.js'
/**
 * Production renderer composition.
 *
 * The base renderer owns the platform-neutral scene protocol. This module
 * assembles the atlas shader, animated water and instanced particles that a
 * browser-facing world uses on top of that protocol.
 */

type TransformableThreeMesh = ThreeMesh & {
  readonly position: ThreeVector3
  readonly rotation: ThreeEuler
  readonly scale: ThreeVector3
}

const applyChunkShaderTime = (
  chunkMaterials: ReadonlyArray<{ readonly uniforms: Record<string, ThreeUniform> }>,
  animationSecs: number,
): void => {
  for (const chunkMaterial of chunkMaterials) {
    const time = chunkMaterial.uniforms[CHUNK_SHADER_UNIFORMS.time]
    if (time) {time.value = animationSecs}
  }
}

type ProductionWorldCoordinateEncoded = number

export type ProductionFrame = AnimationClockInput & {
  readonly fovScale?: FovScaleEncoded | undefined
  readonly heldTool?: HeldToolViewEncoded | undefined
  readonly deltaSecs: DeltaTimeSecs
  readonly cameraPosition: Readonly<{
    worldX: ProductionWorldCoordinateEncoded
    worldY: ProductionWorldCoordinateEncoded
    worldZ: ProductionWorldCoordinateEncoded
  }>
  readonly interaction?: InteractionFrameInputEncoded | undefined
  /** Defaults to the renderer's current dimension, initially `overworld`. */
  readonly dimension?: Dimension | undefined
}

export type ProductionWorldRenderer<TShaderMaterial extends ThreeMaterial> = WorldRenderer & {
  readonly chunkMaterial: TShaderMaterial
  readonly waterMaterial: TShaderMaterial
  readonly waterUniforms: Record<string, ThreeUniform>
  readonly particlePool: ParticlePool
  readonly particleService: ParticleService['Service']
  readonly particles: ParticleSystem<TShaderMaterial>
  readonly setEnvironment: (environment: RenderEnvironmentPlan) => Effect.Effect<void>
  readonly advanceFrame: (frame: ProductionFrame) => Effect.Effect<void, ParticlePoolInputError | AnimationClockInputError>
}

export type ProductionWorldRendererOptions<
  TEntityMaterial extends ThreeMaterial = ThreeMaterial,
  TItemIconTexture extends ThreeTexture = ThreeTexture,
> = Omit<
  WorldRendererOptions<ThreeMaterial, TEntityMaterial, TItemIconTexture>,
  'material' | 'cutoutMaterial' | 'transparentMaterial' | 'applyMaterialEnvironment' | 'beforeDraw'
> & {
  readonly particles?: ParticlePoolOptions
  readonly reducedMotion?: boolean
}

type UpdatablePresentationTexture = RenderPresentationTexture & {
  readonly dispose: () => void
  generateMipmaps: boolean
  magFilter: number
  minFilter: number
  needsUpdate: boolean
}

type ProductionPresentation<TTexture extends RenderPresentationTexture> = Readonly<{
  armTexture: TTexture & UpdatablePresentationTexture
  interaction: InteractionRenderer
  heldTool: ReturnType<typeof createHeldToolRenderer>
  sky: SkyRenderer
}>

const ZERO = 0
const ONE = 1
const TICKS_PER_SECOND = 20
const presentationAspect = (viewport: Viewport): number => {
  if (viewport.width > ZERO && viewport.height > ZERO) { return viewport.width / viewport.height }
  return ONE
}

const IDLE_INTERACTION_FRAME: InteractionFrameInputEncoded = {
  action: 'idle',
  actionProgress: ZERO,
  damageDirection: { x: ZERO, y: ZERO },
  damageIntensity: ZERO,
  gaitPhaseRadians: ZERO,
  miningProgress: ZERO,
  movementIntensity: ZERO,
  reducedMotion: false,
}

const INITIAL_FRAME: ProductionFrame = {
  ...Schema.decodeUnknownSync(AnimationClockInputSchema)({
    partialTick: ZERO,
    simulationTick: ZERO,
    timeOfDayTicks: ZERO,
  }),
  cameraPosition: { worldX: ZERO, worldY: ZERO, worldZ: ZERO },
  deltaSecs: Schema.decodeUnknownSync(ParticleDeltaSecsSchema)(ZERO),
}

const createProductionPresentation = <
  TTexture extends RenderPresentationTexture,
  TGeometry extends ThreeBufferGeometry,
  TBasicMaterial extends PresentationBasicMaterial<TTexture>,
  TLineMaterial extends PresentationMaterial,
  TPointsMaterial extends PresentationMaterial,
>(
  surface: ProductionPresentationSurface<TTexture, TGeometry, TBasicMaterial, TLineMaterial, TPointsMaterial> | undefined,
  atlasTexture: TTexture,
): ProductionPresentation<TTexture> | undefined => {
  if (!surface) {
    return undefined
  }
  const armTexture = new surface.DataTexture(
    makeFirstPersonArmTextureData(),
    FIRST_PERSON_ARM_TEXTURE_WIDTH,
    FIRST_PERSON_ARM_TEXTURE_HEIGHT,
  )
  armTexture.magFilter = surface.NearestFilter
  armTexture.minFilter = surface.NearestFilter
  armTexture.generateMipmaps = false
  armTexture.needsUpdate = true
  return {
    armTexture,
    heldTool: createHeldToolRenderer(surface),
    interaction: createInteractionRenderer(surface, { arm: armTexture, heldItem: atlasTexture }),
    sky: createSkyRenderer(surface),
  }
}

const drawProductionPresentation = <TTexture extends RenderPresentationTexture>(
  presentation: ProductionPresentation<TTexture>,
  input: Readonly<{
    camera: MirroredCameraState
    dimension: Dimension
    frame: ProductionFrame | undefined
    reducedMotion: boolean | undefined
    fovDegrees: number
    aspect: number
  }>,
): Effect.Effect<void, unknown> =>
  Effect.gen(function* updatePresentationFrame() {
    const { camera, dimension, frame, reducedMotion, fovDegrees, aspect } = input
    const currentFrame = frame ?? INITIAL_FRAME
    const { timeOfDayTicks } = currentFrame
    yield* Effect.fromResult(presentation.sky.update({
      cameraPitchRadians: camera.rotation.x,
      cameraPosition: {
        x: camera.position.x,
        y: camera.position.y,
        z: camera.position.z,
      },
      cameraYawRadians: camera.rotation.y,
      dimension: currentFrame.dimension ?? dimension,
      moonPhase: Math.floor(currentFrame.simulationTick / SKY_DAY_LENGTH_TICKS) % SKY_MOON_PHASE_COUNT,
      partialTick: currentFrame.partialTick,
      simulationTick: currentFrame.simulationTick,
      timeOfDayTicks,
    }))
    const interaction = frame?.interaction ?? IDLE_INTERACTION_FRAME
    yield* Effect.fromResult(presentation.interaction.update({
      ...interaction,
      reducedMotion: reducedMotion ?? interaction.reducedMotion,
    }))
    yield* Effect.fromResult(presentation.heldTool.update({ aspect, effectiveFov: fovDegrees * (frame?.fovScale ?? ONE), spinRadians: currentFrame.simulationTick / TICKS_PER_SECOND, view: frame?.heldTool ?? { kind: 'none' } }))
  })

const makeBeforeDraw = (
  presentation: ProductionPresentation<RenderPresentationTexture> | undefined,
  readFrame: () => ProductionFrame | undefined,
  settings: Readonly<{ readDimension: () => Dimension; reducedMotion: boolean | undefined; fovDegrees: number; readAspect: () => number }>,
): WorldRendererOptions['beforeDraw'] => {
  if (!presentation) {
    return undefined
  }
  return (camera) => drawProductionPresentation(presentation, {
    aspect: settings.readAspect(),
    camera,
    dimension: settings.readDimension(),
    fovDegrees: settings.fovDegrees,
    frame: readFrame(),
    reducedMotion: settings.reducedMotion,
  })
}

const attachPresentation = <TTexture extends RenderPresentationTexture>(
  renderer: WorldRenderer,
  presentation: ProductionPresentation<TTexture> | undefined,
): Effect.Effect<void> => {
  if (!presentation) {
    return Effect.void
  }
  return Effect.gen(function* attachPresentationObjects() {
    yield* renderer.attachSceneObject(presentation.sky.sceneObject)
    yield* renderer.attachSceneObject(presentation.interaction.sceneObject)
    yield* renderer.attachCameraObject(presentation.interaction.cameraObject)
    yield* renderer.attachCameraObject(presentation.heldTool.object)
  })
}

const detachPresentation = <TTexture extends RenderPresentationTexture>(
  renderer: WorldRenderer,
  presentation: ProductionPresentation<TTexture> | undefined,
): Effect.Effect<void> => {
  if (!presentation) {
    return Effect.void
  }
  return Effect.gen(function* detachPresentationObjects() {
    yield* renderer.detachSceneObject(presentation.sky.sceneObject)
    yield* renderer.detachSceneObject(presentation.interaction.sceneObject)
    yield* renderer.detachCameraObject(presentation.interaction.cameraObject)
    yield* renderer.detachCameraObject(presentation.heldTool.object)
  })
}

const disposePresentation = (presentation: ProductionPresentation<RenderPresentationTexture> | undefined): void => {
  if (!presentation) {
    return
  }
  presentation.sky.dispose()
  presentation.interaction.dispose()
  presentation.heldTool.dispose()
  presentation.armTexture.dispose()
}

export type ProductionPresentationSurface<
  TTexture extends RenderPresentationTexture,
  TGeometry extends ThreeBufferGeometry,
  TBasicMaterial extends PresentationBasicMaterial<TTexture>,
  TLineMaterial extends PresentationMaterial,
  TPointsMaterial extends PresentationMaterial,
> = Omit<RenderPresentationSurface<TTexture, TGeometry, TBasicMaterial, TLineMaterial, TPointsMaterial>, 'BufferAttribute'> & {
  readonly BufferAttribute: new (array: Float32Array, itemSize: PresentationItemSize) => ThreeDynamicBufferAttribute
  readonly DataTexture: new (
    data: Uint8Array | Uint8ClampedArray,
    width: number,
    height: number,
  ) => TTexture & UpdatablePresentationTexture
  readonly NearestFilter: number
}

// oxlint-disable max-params -- The public factory keeps its structural inputs explicit.
export const makeProductionWorldRenderer = <
  TCanvas,
  TGeometry extends ThreeBufferGeometry,
  TMaterial extends ThreeMaterial,
  TInstancedGeometry extends ThreeInstancedBufferGeometry,
  TShaderMaterial extends ThreeMaterial,
  TTexture extends RenderPresentationTexture = RenderPresentationTexture,
  TPresentationGeometry extends ThreeBufferGeometry = TGeometry,
  TBasicMaterial extends PresentationBasicMaterial<TTexture> = PresentationBasicMaterial<TTexture>,
  TLineMaterial extends PresentationMaterial = PresentationMaterial,
  TPointsMaterial extends PresentationMaterial = PresentationMaterial,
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
  atlasTexture: TTexture,
  options: ProductionWorldRendererOptions<TMaterial, ThreeMaterialTexture<TMaterial>> = {},
  presentationSurface?: ProductionPresentationSurface<
    TTexture,
    TPresentationGeometry,
    TBasicMaterial,
    TLineMaterial,
    TPointsMaterial
  >,
): Effect.Effect<
  ProductionWorldRenderer<TShaderMaterial>,
  RendererMaterialPolicyError | ParticlePoolInputError | Schema.SchemaError
> => {
  let initialDimension = DEFAULT_DIMENSION
  let aspect = presentationAspect(viewport)
  if (options.dimension !== undefined) {
    initialDimension = options.dimension
  }
  const frameState: {
    activeDimension: Dimension
    latestFrame: ProductionFrame | undefined
    particleFrame: ParticleFrameSnapshot
  } = {
    activeDimension: initialDimension,
    latestFrame: undefined,
    particleFrame: {
      dimension: initialDimension,
      entities: [],
    },
  }
  const buildRenderer = Effect.gen(function* buildProductionRenderer() {
    const chunkMaterials = yield* Effect.gen(function* makeChunkMaterials() {
      const transparent = yield* Effect.fromResult(makeTranslucentChunkMaterial({ atlasTexture, three, viewport }))
      return {
        cutout: makeChunkShaderMaterialVariant({ atlasTexture, three, variant: 'cutout' }),
        opaque: makeChunkShaderMaterial(three, atlasTexture),
        transparent,
      }
    })
    const water = makeWaterMaterial(three, viewport)
    const { particleService, particlePool, particles } = yield* Effect.gen(function* makeProductionParticles() {
      const service = yield* ParticleService
      const pool = yield* ParticleServicePoolAccess
      const system = yield* makeParticleSystem(three, pool, atlasTexture).pipe(
        Effect.tap((particleSystem) => Effect.fromResult(assertRendererMaterialPolicies(water.material, particleSystem.material))),
      )
      return { particlePool: pool, particleService: service, particles: system }
    })
    const presentation = createProductionPresentation(presentationSurface, atlasTexture)
    const beforeDraw = makeBeforeDraw(presentation, () => frameState.latestFrame, {
      fovDegrees: options.fovDegrees ?? CAMERA_FOV_DEGREES,
      readAspect: () => aspect,
      readDimension: () => frameState.activeDimension,
      reducedMotion: options.reducedMotion,
    })
    const { particles: _particles, reducedMotion: _reducedMotion, ...rendererOptions } = options
    const renderer = yield* makeWorldRenderer<TCanvas, TGeometry, TMaterial, TShaderMaterial, TMaterial>(three, canvas, viewport, {
      ...rendererOptions,
      applyMaterialEnvironment: (environment) => {
        applyChunkShaderEnvironment(chunkMaterials.opaque.uniforms, environment)
        applyChunkShaderEnvironment(chunkMaterials.cutout.uniforms, environment)
        applyChunkShaderEnvironment(chunkMaterials.transparent.uniforms, environment)
        const sun = water.uniforms['uSunIntensity']
        if (sun) {sun.value = environment.sunIntensity}
      },
      beforeDraw,
      cutoutMaterial: () => chunkMaterials.cutout.material,
      material: () => chunkMaterials.opaque.material,
      readFovScale: () => frameState.latestFrame?.fovScale,
      transparentMaterial: () => chunkMaterials.transparent.material,
    })
    yield* renderer.attachSceneObject(particles.mesh).pipe(
      Effect.andThen(attachPresentation(renderer, presentation)),
    )

    const advanceParticleFrame = (frame: ProductionFrame) => Effect.gen(function* advanceParticleFrameEffect() {
      frameState.activeDimension = frame.dimension ?? frameState.activeDimension
      const entities = yield* renderer.entitySnapshot
      frameState.particleFrame = {
        dimension: frameState.activeDimension,
        entities: entities.map(({ feetPosition, id }) => ({ feetPosition, id })),
      }
      yield* Effect.fromResult(advanceParticles(particlePool, frame.deltaSecs, frameState.particleFrame))
    })

    return {
      ...renderer,
      advanceFrame: (frame: ProductionFrame) => Effect.gen(function* advanceProductionFrame() {
        const animationSecs = yield* Effect.fromResult(animationTimeSeconds(frame))
        frameState.latestFrame = frame
        yield* advanceParticleFrame(frame)
        yield* renderer.setEntityAnimationTimeSeconds(animationSecs)
        applyChunkShaderTime(Object.values(chunkMaterials), animationSecs)
        applyWaterFrameUniforms(water.uniforms, animationSecs, frame.cameraPosition)
        applyWaterFrameUniforms(chunkMaterials.transparent.uniforms, animationSecs, frame.cameraPosition)
      }).pipe(Effect.andThen(particles.sync)),
      chunkMaterial: chunkMaterials.opaque.material,
      dispose: detachPresentation(renderer, presentation).pipe(
        Effect.andThen(renderer.detachSceneObject(particles.mesh)),
        Effect.andThen(renderer.dispose),
        Effect.andThen(particles.dispose),
        Effect.andThen(Effect.sync(() => disposePresentation(presentation))),
        Effect.andThen(Effect.sync(() => water.material.dispose())),
      ),
      particlePool,
      particleService,
      particles,
      resize: (width: number, height: number) => renderer.resize(width, height).pipe(Effect.tap(() => Effect.sync(() => {
        aspect = presentationAspect({ height, width })
        const resolution = water.uniforms['uResolution']
        const transparentResolution = chunkMaterials.transparent.uniforms['uResolution']
        if (resolution) {resolution.value = [width, height]}
        if (transparentResolution) {transparentResolution.value = [width, height]}
      }))),
      setEnvironment: (environment: RenderEnvironmentPlan) => renderer.setEnvironment(environment).pipe(
        Effect.tap(() => Effect.sync(() => {
          frameState.activeDimension = environment.dimension
          presentation?.sky.setBackdropVisible(false)
        })),
      ),
      waterMaterial: water.material,
      waterUniforms: water.uniforms,
    }
  })
  return buildRenderer.pipe(Effect.provide(ParticleServiceLive({
    pool: options.particles,
    renderContext: () => frameState.particleFrame,
  })))
}
// oxlint-enable max-params
