import { beforeAll, describe, expect, it } from '@effect/vitest'
import { Effect, Option, Result, Schema } from 'effect'
import * as THREE from 'three'
import {
  BLOCK_IDS,
  type BlockId,
  BlockIdSchema,
  WorldPositionSchema,
  blockIdOf,
  blockTypeOfId,
} from '@nerima-games/mc-kernel'
import { ATLAS_LAYOUT, loadAndGenerateBlockTextures } from '../scripts/generate-block-textures'
import {
  PARTICLE_KINDS,
  ParticleService,
  ParticleServiceForPool,
  type ParticleKind,
} from '../src/application/particle-service'
import { makeParticleSystem } from '../src/application/particle-system'
import { TILE_BY_BLOCK_NAME } from '../src/domain/block-texture-map'
import { makeParticlePool, PARTICLE_ALPHA_TEST, PARTICLE_UV_SPAN, readSlot } from '../src/domain/particle-pool'
import { tileUvOrigin } from '../src/domain/texture-atlas'

const surface = {
  ...THREE,
  BufferGeometry: class extends THREE.BufferGeometry<THREE.NormalBufferAttributes> {},
}
const position = Schema.decodeUnknownSync(WorldPositionSchema)({ dimension: 'overworld', x: 100, y: 64, z: -50 })

const poolWith = (kind: ParticleKind, block?: BlockId) =>
  Effect.gen(function* () {
    const pool = yield* Effect.fromResult(makeParticlePool({ capacity: 16 }))
    yield* Effect.gen(function* () {
      const service = yield* ParticleService
      expect(yield* service.spawn({ block, kind, position })).toBe(1)
    }).pipe(Effect.provide(ParticleServiceForPool(pool, {
      renderContext: () => ({ dimension: 'overworld', entities: [] }),
    })))
    return pool
  })

const tileOriginOf = (kind: ParticleKind, block?: BlockId) =>
  Effect.gen(function* () {
    const slot = readSlot(yield* poolWith(kind, block), 0)
    if (slot === undefined) {
      throw new Error('the spawned particle has no active slot')
    }
    return { u: slot.uvU, v: slot.uvV }
  })

describe('particles sample texels the shader keeps', () => {
  let atlas: Uint8Array | undefined = undefined

  beforeAll(async () => {
    const generated = await loadAndGenerateBlockTextures()
    if (generated._tag === 'Success') {
      atlas = generated.value.rgba
    }
  })

  const alphasAt = ({ u, v }: Readonly<{ u: number; v: number }>): ReadonlyArray<number> => {
    if (atlas === undefined) {
      throw new Error('the block texture atlas was not generated')
    }
    const { height, width } = ATLAS_LAYOUT
    const alphas: Array<number> = []
    for (let y = Math.floor((1 - v - PARTICLE_UV_SPAN) * height); y < Math.ceil((1 - v) * height); y += 1) {
      for (let x = Math.floor(u * width); x < Math.ceil((u + PARTICLE_UV_SPAN) * width); x += 1) {
        alphas.push((atlas[(y * width + x) * 4 + 3] ?? 0) / 255)
      }
    }
    return alphas
  }

  // The shader discards every texel below the alpha test, so a transparent tile draws nothing at all.
  it.effect.each(PARTICLE_KINDS)('%s', (kind) =>
    Effect.gen(function* () {
      expect(Math.min(...alphasAt(yield* tileOriginOf(kind)))).toBeGreaterThanOrEqual(PARTICLE_ALPHA_TEST)
    }),
  )

  it.effect('every registered block shows its own side texture', () =>
    Effect.gen(function* () {
      const textured = BLOCK_IDS.flatMap((block) => {
        const blockType = Result.getOrThrow(blockTypeOfId(block))
        if (blockType === undefined || blockType === 'air') {
          return []
        }
        return [{ block, blockType }]
      })
      expect(textured.length).toBeGreaterThan(100)

      for (const { block, blockType } of textured) {
        const expected = Result.getOrThrow(tileUvOrigin(TILE_BY_BLOCK_NAME[blockType].side))
        const origin = yield* tileOriginOf('block-break', block)

        expect(origin.u, blockType).toBeCloseTo(expected.u, 6)
        expect(origin.v, blockType).toBeCloseTo(expected.v, 6)
        expect(Math.max(...alphasAt(origin)), blockType).toBeGreaterThanOrEqual(PARTICLE_ALPHA_TEST)
      }
    }),
  )

  it.effect('air and unregistered ids keep the plain tile', () =>
    Effect.gen(function* () {
      const plain = yield* tileOriginOf('block-break')
      const air = Option.getOrThrow(blockIdOf('air'))
      const unregistered = Schema.decodeUnknownSync(BlockIdSchema)(65_535)

      expect(yield* tileOriginOf('block-break', air)).toStrictEqual(plain)
      expect(yield* tileOriginOf('block-break', unregistered)).toStrictEqual(plain)
    }),
  )
})

describe('the particle mesh survives frustum culling', () => {
  it.effect('draws particles in view when the world origin is not', () =>
    Effect.gen(function* () {
      const system = yield* makeParticleSystem(surface, yield* poolWith('entity-hit'), new THREE.Texture())
      yield* system.sync
      const { mesh } = system
      if (!(mesh instanceof THREE.Mesh)) {
        throw new Error('the particle system did not build a three mesh')
      }
      const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 1000)
      camera.position.set(position.x, position.y, position.z + 3)
      camera.updateMatrixWorld(true)
      mesh.updateMatrixWorld(true)
      const frustum = new THREE.Frustum().setFromProjectionMatrix(
        new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
      )

      expect(frustum.containsPoint(new THREE.Vector3(position.x, position.y, position.z))).toBe(true)
      expect(yield* system.drawnInstances).toBe(4)
      // The same condition WebGLRenderer applies before it draws an object.
      expect(!mesh.frustumCulled || frustum.intersectsObject(mesh)).toBe(true)
    }),
  )
})
