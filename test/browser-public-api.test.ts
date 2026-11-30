import { Effect, Layer } from 'effect'
import { describe, expect, expectTypeOf, it } from 'vitest'

import {
  DEFAULT_COLOR_FILTER_INPUT,
  QUALITY_PRESETS,
  type PostProcessingRendererFactory,
} from '../src/index.js'
import {
  GpuTimerService,
  createPostProcessingFactory,
  type GpuTimerServiceApi,
  type GpuTimerServiceFailure,
} from '../src/browser.js'

type BrowserPostProcessingFactoryOptions = Parameters<typeof createPostProcessingFactory>[0]
type BrowserGpuTiming = Parameters<BrowserPostProcessingFactoryOptions['onGpuTiming']>[0]

describe('public browser post-processing factory', () => {
  it('exports a factory whose options and result are usable from the public entries', () => {
    const options: BrowserPostProcessingFactoryOptions = {
      captureRefraction: () => undefined,
      getColorFilter: () => DEFAULT_COLOR_FILTER_INPUT,
      getPixelRatio: () => 1,
      getQuality: () => QUALITY_PRESETS.high,
      getViewport: () => ({ height: 720, width: 1280 }),
      onGpuTiming: () => undefined,
      onPresentedImage: () => undefined,
      onSsim: () => undefined,
      onSurface: () => undefined,
    }
    const factory = createPostProcessingFactory(options)

    expect(factory).toBeTypeOf('function')
    expectTypeOf(factory).toEqualTypeOf<PostProcessingRendererFactory>()
  })
})

describe('public browser GPU timer service', () => {
  it('exports the service tag and the timing shape the factory reports', () => {
    const api: GpuTimerServiceApi = {
      begin: Effect.void,
      dispose: Effect.void,
      end: Effect.void,
      poll: Effect.succeed(undefined),
      supported: false,
    }
    const timing: BrowserGpuTiming = { latestGpuTimeMs: undefined, service: api }
    const provided = Effect.runSync(
      Effect.gen(function* provideGpuTimerService() {
        return yield* GpuTimerService
      }).pipe(Effect.provide(Layer.succeed(GpuTimerService, api))),
    )

    expect(provided).toBe(api)
    expect(timing.service.supported).toBe(false)
    expectTypeOf<GpuTimerServiceApi['poll']>().toEqualTypeOf<
      Effect.Effect<number | undefined, GpuTimerServiceFailure>
    >()
  })
})
