import * as THREE from 'three'
import { blockIdOf } from '@nerima-games/mc-kernel'
import { Option, Result } from 'effect'
import { makeChunkShaderMaterial } from '../../src/application/world-renderer.js'
import { buildBlockShapeGeometry } from '../../src/domain/chunk-geometry.js'
import { tileIndexForBlockName } from '../../src/domain/block-texture-map.js'
import { CHUNK_SHADER_ATTRIBUTES } from '../../src/domain/chunk-shader.js'

const atlas = await new THREE.TextureLoader().loadAsync(new URL('../../src/assets/block-textures/atlas.png', import.meta.url).href)
atlas.flipY = true
atlas.colorSpace = THREE.NoColorSpace
atlas.generateMipmaps = false
atlas.magFilter = THREE.NearestFilter
atlas.minFilter = THREE.NearestFilter
atlas.needsUpdate = true

for (const block of ['end_rod', 'redstone_torch'] as const) {
  for (const mode of ['old', 'candidate'] as const) {
    const canvas = document.createElement('canvas')
    canvas.width = 64
    canvas.height = 128
    canvas.id = `${block}-${mode}`
    document.body.append(canvas)
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true })
    renderer.setSize(64, 128, false)
    renderer.setClearColor(0x487577, 1)
    const height = block === 'end_rod' ? 15 / 16 : 10 / 16
    const quad = {
      ao: 0, blockId: Option.getOrThrow(blockIdOf(block)), direction: 'zPos' as const,
      kind: 'blockModel' as const, nx: 0, ny: 0, nz: 1, role: 'side' as const,
      vertices: [[0, 0, 0], [2 / 16, 0, 0], [2 / 16, height, 0], [0, height, 0]] as const,
    } as const
    const tile = Result.getOrThrow(tileIndexForBlockName(block, 'side'))
    const buffers = buildBlockShapeGeometry([quad], 0, 0, () => [255, 255, 255], () => tile)
    if (mode === 'candidate') {
      buffers.uvs.set([7 / 16, 0, 9 / 16, 0, 9 / 16, 1, 7 / 16, 1])
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(buffers.positions, 3))
    geometry.setAttribute('normal', new THREE.BufferAttribute(buffers.normals, 3))
    geometry.setAttribute('uv', new THREE.BufferAttribute(buffers.uvs, 2))
    geometry.setAttribute('color', new THREE.BufferAttribute(buffers.colors, 3, true))
    geometry.setAttribute(CHUNK_SHADER_ATTRIBUTES.tileIndex, new THREE.BufferAttribute(buffers.tileIndices, 1))
    geometry.setAttribute(CHUNK_SHADER_ATTRIBUTES.animationKind, new THREE.BufferAttribute(buffers.animationKinds, 1))
    geometry.setIndex(Array.from(buffers.indices))
    const { material } = makeChunkShaderMaterial<HTMLCanvasElement, THREE.BufferGeometry, THREE.MeshBasicMaterial, THREE.ShaderMaterial>(THREE, atlas)
    const scene = new THREE.Scene()
    scene.add(new THREE.Mesh(geometry, material))
    const camera = new THREE.OrthographicCamera(-0.15, 0.15, height * 0.6, -height * 0.6, 0.1, 10)
    camera.position.set(1 / 16, height / 2, 2)
    camera.lookAt(1 / 16, height / 2, 0)
    renderer.render(scene, camera)
    document.body.dataset[`${block}${mode}`] = canvas.toDataURL('image/png')
    renderer.dispose()
    geometry.dispose()
    material.dispose()
  }
}
document.body.dataset['rodUvProbe'] = 'done'
