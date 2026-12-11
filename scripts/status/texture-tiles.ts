import { readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

// DoD-2 asks for at least 140 texture-atlas tiles (mc-compose
// docs/execution/completion-criteria.md). The block texture manifest records
// how many tiles the committed atlas holds; the registry allows only this
// repository's CI to publish `content/texture-tiles`.

export const TEXTURE_TILES_THRESHOLD = 140

export type TextureTilesCheck = {
  readonly id: 'content/texture-tiles'
  readonly title: string
  readonly group: 'content'
  readonly owner: 'mc-render'
  readonly verdict: 'pass' | 'fail'
  readonly value: number
  readonly threshold: string
  readonly unit: 'tiles'
  readonly evidence: ReadonlyArray<never>
  readonly testRef: { readonly file: string }
  readonly measuredAt: string
}

export const tileCountOf = (manifest: unknown): number => {
  if (typeof manifest === 'object' && manifest !== null && 'tileCount' in manifest) {
    const { tileCount } = manifest
    if (typeof tileCount === 'number' && Number.isSafeInteger(tileCount) && tileCount >= 0) {
      return tileCount
    }
  }
  throw new Error('block texture manifest has no non-negative integer tileCount')
}

export const measureTextureTiles = (tileCount: number, measuredAt: string): TextureTilesCheck => ({
  id: 'content/texture-tiles',
  title: 'テクスチャアトラスのタイル数',
  group: 'content',
  owner: 'mc-render',
  verdict: tileCount >= TEXTURE_TILES_THRESHOLD ? 'pass' : 'fail',
  value: tileCount,
  threshold: `≥${String(TEXTURE_TILES_THRESHOLD)}`,
  unit: 'tiles',
  evidence: [],
  testRef: { file: 'test/texture-tiles-status.test.ts' },
  measuredAt,
})

if (import.meta.main) {
  const { values } = parseArgs({ options: { out: { type: 'string', default: 'texture-tiles-check.json' } } })
  const out = values.out ?? 'texture-tiles-check.json'
  const manifest: unknown = JSON.parse(
    readFileSync(new URL('../../src/assets/block-textures/manifest.json', import.meta.url), 'utf8'),
  )
  const check = measureTextureTiles(tileCountOf(manifest), new Date().toISOString())
  writeFileSync(out, `${JSON.stringify(check)}\n`, 'utf8')
  process.stdout.write(`${check.id}: ${check.verdict} (${String(check.value)} ${check.threshold})\n`)
}
