import { expect, test } from '@playwright/test'

test('compares the same rod faces using old and candidate UV coordinates', async ({ page }) => {
  await page.goto('http://127.0.0.1:5182/apps/shader-probe/')
  await page.addScriptTag({ type: 'module', url: '/apps/shader-probe/rod-uv-probe.ts' })
  await expect(page.locator('body')).toHaveAttribute('data-rod-uv-probe', 'done')
  for (const block of ['end_rod', 'redstone_torch']) {
    for (const mode of ['old', 'candidate']) {
      const image = await page.locator(`#${block}-${mode}`).screenshot()
      console.log(`ROD_UV_IMAGE ${block} ${mode} ${image.toString('base64')}`)
    }
  }
})
