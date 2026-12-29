import { describe, expect, it } from '@effect/vitest'
import type { BlockPosition } from '@nerima-games/mc-kernel'
import { LightQueueUnderflowError, type LightReading } from '@nerima-games/mc-worldgen'
import { Effect, Result } from 'effect'
import * as FastCheck from 'fast-check'
import { blockId, blockPosition } from './support/kernel-brands'
import { makeChunkStoreLightColor } from '../src/application/chunk-store-mesher'
import type { MeshQuad } from '../src/domain/chunk-geometry'

const quad = (overrides: Partial<MeshQuad> = {}): MeshQuad => ({
  blockId: blockId(1),
  direction: 'yPos',
  role: 'top',
  lx: 0,
  y: 0,
  lz: 0,
  width: 1,
  height: 1,
  ao: 0,
  ...overrides,
})

describe('makeChunkStoreLightColor', () => {
  it.effect('reads each distinct boundary sample once and preserves its colour', () =>
    Effect.gen(function* () {
      const samples = [
        quad({ direction: 'xNeg' }),
        quad({ direction: 'xNeg' }),
        quad({ direction: 'xNeg', lz: 1 }),
        quad({ direction: 'xNeg', y: 1 }),
        quad({ direction: 'xPos' }),
      ]
      const requested: Array<BlockPosition> = []
      const color = yield* makeChunkStoreLightColor(
        {
          getLight: (position) => {
            requested.push(position)
            return Effect.succeed<LightReading>({ _tag: 'Light', sky: 15, block: requested.length })
          },
        },
        { cx: -1, cz: -1 },
        samples,
      )

      expect(requested).toStrictEqual([
        blockPosition(-17, 0, -16),
        blockPosition(-17, 0, -15),
        blockPosition(-17, 1, -16),
        blockPosition(-15, 0, -16),
      ])
      expect(samples.map((sample) => color(sample).slice(1))).toStrictEqual([
        [255, 17], [255, 17], [255, 34], [255, 51], [255, 68],
      ])
    }),
  )

  it('preserves light queue failures in the typed error channel for arbitrary indices', () => {
    FastCheck.assert(
      FastCheck.property(FastCheck.integer(), (index) => {
        const failure = new LightQueueUnderflowError({ index })
        const result = Effect.runSync(
          Effect.result(
            makeChunkStoreLightColor(
              { getLight: () => Effect.fail(failure) },
              { cx: 0, cz: 0 },
              [quad()],
            ),
          ),
        )
        return Result.isFailure(result) && result.failure === failure
      }),
    )
  })

  it('preserves light queue failures at and just outside the array index boundaries', () => {
    for (const index of [-1, 0, 1]) {
      const failure = new LightQueueUnderflowError({ index })
      const result = Effect.runSync(
        Effect.result(
          makeChunkStoreLightColor(
            { getLight: () => Effect.fail(failure) },
            { cx: 0, cz: 0 },
            [quad()],
          ),
        ),
      )

      expect(Result.isFailure(result) && result.failure).toBe(failure)
    }
  })

  it.effect('reads the neighbouring world cell at a negative chunk boundary', () =>
    Effect.gen(function* () {
      const requested: Array<BlockPosition> = []
      const color = yield* makeChunkStoreLightColor(
        {
          getLight: (position) => {
            requested.push(position)
            return Effect.succeed<LightReading>({ _tag: 'Light', sky: 15, block: 7 })
          },
        },
        { cx: 2, cz: -1 },
        [quad({ direction: 'xNeg' })],
      )

      expect(requested).toStrictEqual([blockPosition(31, 0, -16)])
      expect(color(quad({ direction: 'xNeg' })).slice(1)).toStrictEqual([255, 119])
    }),
  )

  it.effect('maps missing data to darkness and clamps malformed stored levels', () =>
    Effect.gen(function* () {
      const missing = yield* makeChunkStoreLightColor(
        { getLight: () => Effect.succeed<LightReading>({ _tag: 'ChunkNotLoaded' }) },
        { cx: 0, cz: 0 },
        [quad()],
      )
      expect(missing(quad()).slice(1)).toStrictEqual([0, 0])

      const malformed = yield* makeChunkStoreLightColor(
        { getLight: () => Effect.succeed<LightReading>({ _tag: 'Light', sky: 99, block: -4 }) },
        { cx: 0, cz: 0 },
        [quad()],
      )
      expect(malformed(quad()).slice(1)).toStrictEqual([255, 0])
    }),
  )

  it.effect('takes a fresh snapshot for every dirty re-mesh', () =>
    Effect.gen(function* () {
      let block = 2
      const store = {
        getLight: () => Effect.succeed<LightReading>({ _tag: 'Light', sky: 0, block }),
      }
      const first = yield* makeChunkStoreLightColor(store, { cx: 0, cz: 0 }, [quad()])
      block = 12
      const second = yield* makeChunkStoreLightColor(store, { cx: 0, cz: 0 }, [quad()])

      expect(first(quad())[2]).toBe(34)
      expect(second(quad())[2]).toBe(204)
    }),
  )
})
