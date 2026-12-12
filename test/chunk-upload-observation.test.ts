import { describe, expect, it } from '@effect/vitest'
import { Effect, Ref } from 'effect'
import * as FastCheck from 'fast-check'
import { vi } from 'vitest'
import { makeUploadTracker } from '../src/application/chunk-upload-observation'
import { makeProductionWorldRenderer, makeWorldRenderer } from '../src/application/world-renderer'
import { makeProductionWorldRenderer as makeBrowserProductionWorldRenderer } from '../src/application/world-renderer-production'
import { attachWorldRenderer, type DirtyBatch } from '../src/application/world-sync'
import { FAKE_CANVAS, makeFakeThree } from './support/fake-three'
import { blockId, chunkCoord, position } from './support/kernel-brands'
import { RenderDistanceChunks, chunkKeyOf } from '@nerima-games/mc-kernel'
import { buildChunkGeometry, type MeshQuad } from '../src/domain/chunk-geometry'

const quad: MeshQuad = {
  blockId: blockId(1), direction: 'yPos', role: 'top', lx: 0, y: 0, lz: 0,
  width: 1, height: 1, ao: 0,
}

describe('chunk upload observation', () => {
  it('keeps an unavailable attribute unobservable after invalidation', () => {
    const tracker = makeUploadTracker()
    const attribute = { needsUpdate: false }
    tracker.watch(attribute)
    tracker.invalidate(attribute)
    expect(tracker.state()).toBe('unobservable')
  })

  it('requires every observed attribute to be uploaded', () => {
    FastCheck.assert(FastCheck.property(
      FastCheck.array(FastCheck.boolean(), { minLength: 1, maxLength: 12 }),
      (uploaded) => {
        const tracker = makeUploadTracker()
        const callbacks: Array<() => void> = []
        for (const _ of uploaded) {
          const attribute = { needsUpdate: false, onUpload: (callback: () => void) => { callbacks.push(callback) } }
          tracker.watch(attribute)
        }
        uploaded.forEach((done, index) => { if (done) { callbacks[index]?.() } })
        if (uploaded.every(Boolean)) { expect(tracker.state()).toBe('uploaded') }
        else { expect(tracker.state()).toBe('meshed') }
      },
    ))
  })

  it.effect('distinguishes absent, pending, failed and empty columns', () => Effect.gen(function* () {
    const renderer = yield* makeWorldRenderer(makeFakeThree(), FAKE_CANVAS, { width: 640, height: 480 })
    const pending = chunkCoord(0, 0)
    const failed = chunkCoord(2, 0)
    const empty = chunkCoord(4, 0)
    const attachment = yield* attachWorldRenderer(renderer, {
      subscribeDirty: Effect.succeed({
        drain: Effect.succeed({ changed: [pending, failed, empty], removed: [] }),
        unsubscribe: Effect.void,
      }),
    }, (chunk) => {
      if (chunk.cx === 0) { return Effect.succeed(undefined) }
      if (chunk.cx === 2) {
        return Effect.fail({ _tag: 'BlockTextureLookupError', blockName: 'missing', reason: 'unknown-block', role: 'top' } as const)
      }
      return Effect.succeed([])
    }, { observeUploads: true })
    yield* attachment.update
    expect((yield* attachment.observeChunk(pending)).state).toBe('pending')
    expect((yield* attachment.observeChunk(failed)).state).toBe('failed')
    expect((yield* attachment.observeChunk(empty)).state).toBe('empty')
    expect((yield* attachment.observeChunk(chunkCoord(9, 0))).state).toBe('absent')
    yield* attachment.detach
    yield* renderer.dispose
  }))

  it.effect('tracks upload, deferred remeshing, region replacement and removal', () => Effect.gen(function* () {
    const three = makeFakeThree()
    const renderer = yield* makeWorldRenderer(three, FAKE_CANVAS, { width: 640, height: 480 })
    const first = chunkCoord(0, 0)
    const neighbour = chunkCoord(1, 0)
    const batches = yield* Ref.make<ReadonlyArray<DirtyBatch>>([
      { changed: [first], removed: [] },
      { changed: [first], removed: [] },
      { changed: [neighbour], removed: [] },
      { changed: [], removed: [first] },
    ])
    let defer = false
    const attachment = yield* attachWorldRenderer(renderer, {
      subscribeDirty: Effect.succeed({
        drain: Ref.modify(batches, ([next, ...rest]) => [next ?? { changed: [], removed: [] }, rest]),
        unsubscribe: Effect.void,
      }),
    }, () => {
      if (defer) { return Effect.succeed(undefined) }
      return Effect.succeed([quad])
    }, { observeUploads: true })
    expect((yield* attachment.observeChunk(first)).state).toBe('absent')
    yield* attachment.update
    expect((yield* attachment.observeChunk(first)).state).toBe('meshed')
    three.geometries().filter((geometry) => !geometry.disposed()).forEach((geometry) => geometry.index()?.upload?.())
    expect((yield* attachment.observeChunk(first)).state).toBe('uploaded')
    defer = true
    yield* attachment.update
    expect((yield* attachment.observeChunk(first)).state).toBe('uploaded')
    defer = false
    yield* attachment.update
    expect((yield* attachment.observeChunk(neighbour)).state).toBe('meshed')
    three.geometries().filter((geometry) => !geometry.disposed()).forEach((geometry) => geometry.index()?.upload?.())
    expect((yield* attachment.observeChunk(neighbour)).state).toBe('uploaded')
    yield* attachment.update
    expect((yield* attachment.observeChunk(first)).state).toBe('absent')
    expect((yield* attachment.observeChunk(neighbour)).state).toBe('meshed')
    yield* attachment.detach
    yield* renderer.dispose
  }))

  it.effect('keeps geometry created before observation unobservable and preserves observation on spread', () => Effect.gen(function* () {
    const three = makeFakeThree()
    const renderer = yield* makeWorldRenderer(three, FAKE_CANVAS, { width: 640, height: 480 })
    const chunk = chunkCoord(0, 0)
    yield* renderer.setChunk(chunkKeyOf(chunk), buildChunkGeometry([quad]))
    expect((yield* renderer.readChunkUpload!(chunkKeyOf(chunk)))?.parts[0]?.state).toBe('unobservable')
    renderer.enableUploadObservation?.()
    renderer.enableUploadObservation?.()
    expect((yield* renderer.readChunkUpload!(chunkKeyOf(chunk)))?.parts[0]?.state).toBe('unobservable')
    const wrapper = { ...renderer }
    const attachment = yield* attachWorldRenderer(wrapper, {
      subscribeDirty: Effect.succeed({
        drain: Effect.succeed({ changed: [chunk], removed: [] }),
        unsubscribe: Effect.void,
      }),
    }, () => Effect.succeed([quad]), { observeUploads: true })
    yield* attachment.update
    expect((yield* attachment.observeChunk(chunk)).state).toBe('meshed')
    three.geometries().filter((geometry) => !geometry.disposed()).forEach((geometry) => geometry.index()?.upload?.())
    expect((yield* attachment.observeChunk(chunk)).state).toBe('uploaded')
    yield* attachment.detach
    yield* renderer.dispose
  }))

  for (const factory of [
    (three: ReturnType<typeof makeFakeThree>) => makeProductionWorldRenderer(three, FAKE_CANVAS, { width: 640, height: 480 }, { isTexture: true }, { particles: { capacity: 1 } }),
    (three: ReturnType<typeof makeFakeThree>) => makeBrowserProductionWorldRenderer(three, FAKE_CANVAS, { width: 640, height: 480 }, { isTexture: true }, { particles: { capacity: 1 } }),
  ]) {
    it.effect('observes uploads through a production renderer composition', () => Effect.gen(function* () {
      const three = makeFakeThree()
      const renderer = yield* factory(three)
      const chunk = chunkCoord(0, 0)
      const attachment = yield* attachWorldRenderer(renderer, {
        subscribeDirty: Effect.succeed({ drain: Effect.succeed({ changed: [chunk], removed: [] }), unsubscribe: Effect.void }),
      }, () => Effect.succeed([quad]), { observeUploads: true })
      yield* attachment.update
      expect((yield* attachment.observeChunk(chunk)).state).toBe('meshed')
      three.geometries().filter((geometry) => !geometry.disposed()).forEach((geometry) => geometry.index()?.upload?.())
      expect((yield* attachment.observeChunk(chunk)).state).toBe('uploaded')
      yield* attachment.detach
      yield* renderer.dispose
    }))
  }

  it.effect('aggregates component states and visibility, including failed remeshing', () => Effect.gen(function* () {
    const renderer = yield* makeWorldRenderer(makeFakeThree(), FAKE_CANVAS, { width: 640, height: 480 })
    const chunk = chunkCoord(0, 0)
    let parts: Array<{ state: 'meshed' | 'uploaded' | 'unobservable'; visible: boolean }> = []
    let fail = false
    const attachment = yield* attachWorldRenderer({ ...renderer, readChunkUpload: () => Effect.sync(() => ({ parts })) }, {
      subscribeDirty: Effect.succeed({ drain: Effect.succeed({ changed: [chunk], removed: [] }), unsubscribe: Effect.void }),
    }, () => {
      if (fail) { return Effect.fail({ _tag: 'BlockTextureLookupError', blockName: 'missing', reason: 'unknown-block', role: 'top' } as const) }
      return Effect.succeed([quad])
    }, { observeUploads: true })
    yield* attachment.update
    for (const first of ['meshed', 'uploaded', 'unobservable'] as const) {
      for (const second of ['meshed', 'uploaded', 'unobservable'] as const) {
        for (const visible of [false, true]) {
          parts = [{ state: first, visible }, { state: second, visible: false }]
          let state = 'uploaded'
          if (first === 'unobservable' || second === 'unobservable') { state = 'unobservable' }
          if (first === 'meshed' || second === 'meshed') { state = 'meshed' }
          expect(yield* attachment.observeChunk(chunk)).toEqual({ state, visible })
        }
      }
    }
    fail = true
    parts = [{ state: 'uploaded', visible: true }]
    yield* attachment.update
    expect(yield* attachment.observeChunk(chunk)).toEqual({ state: 'failed', visible: true })
    yield* attachment.detach
    yield* renderer.dispose
  }))

  it.effect('reports unobservable when a renderer cannot provide a snapshot', () => Effect.gen(function* () {
    const renderer = yield* makeWorldRenderer(makeFakeThree(), FAKE_CANVAS, { width: 640, height: 480 })
    const { readChunkUpload: _readChunkUpload, enableUploadObservation: _enableUploadObservation, ...withoutObservation } = renderer
    const chunk = chunkCoord(0, 0)
    for (const connection of [withoutObservation, { ...renderer, readChunkUpload: () => Effect.succeed(undefined) }]) {
      const attachment = yield* attachWorldRenderer(connection, {
        subscribeDirty: Effect.succeed({ drain: Effect.succeed({ changed: [chunk], removed: [] }), unsubscribe: Effect.void }),
      }, () => Effect.succeed([quad]), { observeUploads: true })
      yield* attachment.update
      expect(yield* attachment.observeChunk(chunk)).toEqual({ state: 'unobservable', visible: false })
      yield* attachment.detach
    }
    yield* renderer.dispose
  }))

  it.effect('tracks each actual region and transparent part for its own column', () => Effect.gen(function* () {
    const three = makeFakeThree()
    const renderer = yield* makeWorldRenderer(three, FAKE_CANVAS, { width: 640, height: 480 })
    const first = chunkCoord(0, 0)
    const second = chunkCoord(1, 0)
    const attachment = yield* attachWorldRenderer(renderer, {
      subscribeDirty: Effect.succeed({ drain: Effect.succeed({ changed: [first, second], removed: [] }), unsubscribe: Effect.void }),
    }, () => Effect.succeed([quad]), { observeUploads: true })
    yield* attachment.update
    yield* renderer.setChunks([
      { key: chunkKeyOf(first), buffers: buildChunkGeometry([quad]), transparentSolidBuffers: buildChunkGeometry([quad]) },
      { key: chunkKeyOf(second), buffers: buildChunkGeometry([]), cutoutBuffers: buildChunkGeometry([quad]) },
    ])
    yield* renderer.draw({ position: position(0, 3, 8), rotation: { order: 'YXZ', x: 0, y: Math.PI, z: 0 }, sourceCapturedAtSecs: undefined })
    expect((yield* renderer.readChunkUpload!(chunkKeyOf(first)))?.parts.every((part) => !part.visible)).toBe(true)
    yield* renderer.draw({ position: position(0, 3, 8), rotation: { order: 'YXZ', x: 0, y: 0, z: 0 }, sourceCapturedAtSecs: undefined })
    const firstParts = (yield* renderer.readChunkUpload!(chunkKeyOf(first)))!.parts
    const secondParts = (yield* renderer.readChunkUpload!(chunkKeyOf(second)))!.parts
    expect(firstParts).toHaveLength(2)
    expect(secondParts).toHaveLength(1)
    expect(firstParts.some((part) => part.visible)).toBe(true)
    const live = three.geometries().filter((geometry) => !geometry.disposed() && geometry.index() !== undefined)
    expect(live).toHaveLength(3)
    live[0]?.index()?.upload?.()
    expect((yield* attachment.observeChunk(first)).state).toBe('meshed')
    live.forEach((geometry) => geometry.index()?.upload?.())
    expect((yield* attachment.observeChunk(first)).state).toBe('uploaded')
    yield* attachment.detach
    yield* renderer.dispose
  }))

  it.effect('forgets a released region tracker before context loss', () => Effect.gen(function* () {
    const listeners = new Map<string, () => void>()
    const canvas = { id: 'release-test', addEventListener: (name: string, callback: () => void) => { listeners.set(name, callback) }, removeEventListener: (name: string) => { listeners.delete(name) } }
    const three = makeFakeThree()
    const renderer = yield* makeWorldRenderer(three, canvas, { width: 640, height: 480 })
    renderer.enableUploadObservation?.()
    const chunk = chunkCoord(0, 0)
    yield* renderer.setChunk(chunkKeyOf(chunk), buildChunkGeometry([quad]))
    const oldIndex = three.geometries().find((geometry) => !geometry.disposed() && geometry.index() !== undefined)?.index()
    expect(oldIndex).toBeDefined()
    yield* renderer.removeChunk(chunkKeyOf(chunk))
    const add = vi.spyOn(Set.prototype, 'add')
    try {
      listeners.get('webglcontextlost')?.()
      expect(add.mock.calls.some(([value]) => value === oldIndex)).toBe(false)
    } finally {
      add.mockRestore()
    }
    yield* renderer.dispose
  }))

  it.effect('keeps a distance-culled region meshed until it is rebuilt', () => Effect.gen(function* () {
    const three = makeFakeThree()
    const renderer = yield* makeWorldRenderer(three, FAKE_CANVAS, { width: 640, height: 480 }, {
      renderDistance: RenderDistanceChunks(2),
    })
    const chunk = chunkCoord(0, 0)
    renderer.enableUploadObservation?.()
    yield* renderer.setChunk(chunkKeyOf(chunk), buildChunkGeometry([quad]))
    yield* renderer.draw({
      position: position(128, 0, 0),
      rotation: { order: 'YXZ', x: 0, y: 0, z: 0 },
      sourceCapturedAtSecs: undefined,
    })
    expect((yield* renderer.readChunkUpload!(chunkKeyOf(chunk)))?.parts).toEqual([{ state: 'meshed', visible: false }])
    yield* renderer.dispose
  }))

  it.effect('reports a newly populated buffer as meshed until its region is rebuilt', () => Effect.gen(function* () {
    const renderer = yield* makeWorldRenderer(makeFakeThree(), FAKE_CANVAS, { width: 640, height: 480 })
    const chunk = chunkCoord(0, 0)
    const buffers = { ...buildChunkGeometry([]) }
    renderer.enableUploadObservation?.()
    yield* renderer.setChunk(chunkKeyOf(chunk), buffers)
    Object.assign(buffers, buildChunkGeometry([quad]))
    expect((yield* renderer.readChunkUpload!(chunkKeyOf(chunk)))?.parts).toEqual([{ state: 'meshed', visible: false }])
    yield* renderer.dispose
  }))

  it.effect('invalidates transparent index uploads when sorting changes', () => Effect.gen(function* () {
    const three = makeFakeThree()
    const renderer = yield* makeWorldRenderer(three, FAKE_CANVAS, { width: 640, height: 480 })
    const chunk = chunkCoord(0, 0)
    const attachment = yield* attachWorldRenderer(renderer, {
      subscribeDirty: Effect.succeed({
        drain: Effect.succeed({ changed: [], removed: [] }),
        unsubscribe: Effect.void,
      }),
    }, () => Effect.succeed([]), { observeUploads: true })
    yield* renderer.setChunks([{
      key: chunkKeyOf(chunk),
      buffers: buildChunkGeometry([]),
      transparentSolidBuffers: buildChunkGeometry([
        { ...quad, direction: 'zPos', lz: -1 },
        { ...quad, direction: 'zPos', lz: 2 },
      ]),
    }])
    const camera = (zAxis: number, yaw: number) => ({
      position: position(0, 0, zAxis),
      rotation: { order: 'YXZ' as const, x: 0, y: yaw, z: 0 },
      sourceCapturedAtSecs: undefined,
    })
    yield* renderer.draw(camera(4, 0))
    const [geometry] = three.geometries()
    geometry?.index()?.upload?.()
    expect((yield* renderer.readChunkUpload!(chunkKeyOf(chunk)))?.parts[0]?.state).toBe('uploaded')
    yield* renderer.draw(camera(-4, Math.PI))
    expect((yield* renderer.readChunkUpload!(chunkKeyOf(chunk)))?.parts[0]?.state).toBe('meshed')
    geometry?.index()?.upload?.()
    expect((yield* renderer.readChunkUpload!(chunkKeyOf(chunk)))?.parts[0]?.state).toBe('uploaded')
    yield* attachment.detach
    yield* renderer.dispose
  }))

  it.effect('invalidates uploads on WebGL context loss', () => Effect.gen(function* () {
    const listeners = new Map<string, () => void>()
    const canvas = {
      id: 'context-test',
      addEventListener: (name: string, callback: () => void) => { listeners.set(name, callback) },
      removeEventListener: (name: string) => { listeners.delete(name) },
    }
    const three = makeFakeThree()
    const renderer = yield* makeWorldRenderer(three, canvas, { width: 640, height: 480 })
    const chunk = chunkCoord(0, 0)
    const attachment = yield* attachWorldRenderer(renderer, {
      subscribeDirty: Effect.succeed({
        drain: Effect.succeed({ changed: [chunk], removed: [] }),
        unsubscribe: Effect.void,
      }),
    }, () => Effect.succeed([quad]), { observeUploads: true })
    yield* attachment.update
    three.geometries().filter((geometry) => !geometry.disposed()).forEach((geometry) => geometry.index()?.upload?.())
    expect((yield* attachment.observeChunk(chunk)).state).toBe('uploaded')
    listeners.get('webglcontextlost')?.()
    expect((yield* attachment.observeChunk(chunk)).state).toBe('meshed')
    three.geometries().filter((geometry) => !geometry.disposed()).forEach((geometry) => geometry.index()?.upload?.())
    expect((yield* attachment.observeChunk(chunk)).state).toBe('uploaded')
    yield* attachment.detach
    yield* renderer.dispose
    expect(listeners.size).toBe(0)
  }))

  it.effect('reports wireframe index uploads as unobservable', () => Effect.gen(function* () {
    const three = makeFakeThree()
    const renderer = yield* makeWorldRenderer(three, FAKE_CANVAS, { width: 640, height: 480 }, { wireframe: true })
    const chunk = chunkCoord(0, 0)
    const attachment = yield* attachWorldRenderer(renderer, {
      subscribeDirty: Effect.succeed({
        drain: Effect.succeed({ changed: [chunk], removed: [] }),
        unsubscribe: Effect.void,
      }),
    }, () => Effect.succeed([quad]), { observeUploads: true })
    yield* attachment.update
    three.geometries().filter((geometry) => !geometry.disposed()).forEach((geometry) => geometry.index()?.upload?.())
    expect((yield* attachment.observeChunk(chunk)).state).toBe('unobservable')
    yield* attachment.detach
    yield* renderer.dispose
  }))

  it.effect('reports an unavailable upload callback separately from uploaded', () => Effect.gen(function* () {
    const three = makeFakeThree()
    const noUpload = { ...three, BufferAttribute: class { needsUpdate = false } }
    const renderer = yield* makeWorldRenderer(noUpload, FAKE_CANVAS, { width: 640, height: 480 })
    const chunk = chunkCoord(0, 0)
    const attachment = yield* attachWorldRenderer(renderer, {
      subscribeDirty: Effect.succeed({
        drain: Effect.succeed({ changed: [chunk], removed: [] }),
        unsubscribe: Effect.void,
      }),
    }, () => Effect.succeed([quad]), { observeUploads: true })
    yield* attachment.update
    expect((yield* attachment.observeChunk(chunk)).state).toBe('unobservable')
    yield* attachment.detach
    yield* renderer.dispose
  }))
})
