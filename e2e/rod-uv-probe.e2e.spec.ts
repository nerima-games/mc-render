import { expect, test } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'

const DATA_URL_PAYLOAD_INDEX = 1

test('compares the same rod faces using old and candidate UV coordinates', async ({ page }) => {
  await page.goto('http://127.0.0.1:5182/apps/shader-probe/')
  await page.addScriptTag({ type: 'module', url: '/apps/shader-probe/rod-uv-probe.ts' })
  await expect(page.locator('body')).toHaveAttribute('data-rod-uv-probe', 'done')
  const names = ['end_rod-old', 'end_rod-candidate', 'redstone_torch-old', 'redstone_torch-candidate']
  const images = await Promise.all(names.map((name) =>
    page.locator(`#${name}`).evaluate((canvas: { toDataURL: (type: string) => string }) => canvas.toDataURL('image/png')),
  ))
  await mkdir('rod-uv-captures', { recursive: true })
  await Promise.all(images.map((image, index) =>
    writeFile(`rod-uv-captures/${names[index]}.png`, Buffer.from(image.split(',')[DATA_URL_PAYLOAD_INDEX] ?? '', 'base64')),
  ))
})
