import { beforeAll, describe, expect, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import * as THREE from 'three'
import { WorldPositionSchema } from '@nerima-games/mc-kernel'
import { ATLAS_LAYOUT, loadAndGenerateBlockTextures } from '../scripts/generate-block-textures'
import {
  PARTICLE_KINDS,
  ParticleService,
  ParticleServiceForPool,
  type ParticleKind,
} from '../src/application/particle-service'
import { makeParticleSystem } from '../src/application/particle-system'
import { makeParticlePool, PARTICLE_ALPHA_TEST, PARTICLE_UV_SPAN, readSlot } from '../src/domain/particle-pool'

const surface = {
  ...THREE,
  BufferGeometry: class extends THREE.BufferGeometry<THREE.NormalBufferAttributes> {},
}
const position = Schema.decodeUnknownSync(WorldPositionSchema)({ dimension: 'overworld', x: 100, y: 64, z: -50 })

const poolWith = (kind: ParticleKind) =>
  Effect.gen(function* () {
    const pool = yield* Effect.fromResult(makeParticlePool({ capacity: 16 }))
    yield* Effect.gen(function* () {
      const service = yield* ParticleService
      expect(yield* service.spawn({ kind, position })).toBe(1)
    }).pipe(Effect.provide(ParticleServiceForPool(pool, {
      renderContext: () => ({ dimension: 'overworld', entities: [] }),
    })))
    return pool
  })

describe('particles sample texels the shader keeps', () => {
  let atlas: Uint8Array | undefined = undefined

  beforeAll(async () => {
    const generated = await loadAndGenerateBlockTextures()
    if (generated._tag === 'Success') {
      atlas = generated.value.rgba
    }
  })

  // The shader discards every texel below the alpha test, so a transparent tile draws nothing at all.
  const lowestAlpha = (uvU: number, uvV: number): number => {
    if (atlas === undefined) {
      throw new Error('the block texture atlas was not generated')
    }
    const { height, width } = ATLAS_LAYOUT
    let lowest = 1
    for (let y = Math.floor((1 - uvV - PARTICLE_UV_SPAN) * height); y < Math.ceil((1 - uvV) * height); y += 1) {
      for (let x = Math.floor(uvU * width); x < Math.ceil((uvU + PARTICLE_UV_SPAN) * width); x += 1) {
        lowest = Math.min(lowest, (atlas[(y * width + x) * 4 + 3] ?? 0) / 255)
      }
    }
    return lowest
  }

  it.effect.each(PARTICLE_KINDS)('%s', (kind) =>
    Effect.gen(function* () {
      const slot = readSlot(yield* poolWith(kind), 0)
      if (slot === undefined) {
        throw new Error('the spawned particle has no active slot')
      }

      expect(lowestAlpha(slot.uvU, slot.uvV)).toBeGreaterThanOrEqual(PARTICLE_ALPHA_TEST)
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
