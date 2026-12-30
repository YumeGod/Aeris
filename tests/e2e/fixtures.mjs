import { expect, test as base } from '@playwright/test'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'

// Only the compiled assets are shared. Each test gets a new simulated
// mailbox, vault and loopback port, even when run after a failed test.
export const test = base.extend({
  fixedTime: [null, { option: true }],
  preview: [
    async ({}, use) => {
      const dir = await mkdtemp(join(tmpdir(), 'aeris-e2e-build-'))
      // Use plain Node for both halves of the demo so its per-build admin
      // key matches and Playwright's module loader never touches the server.
      const worker = new Worker(new URL('./preview.mjs', import.meta.url), { workerData: dir, execArgv: [] })
      try {
        await once(worker, 'message')
        await use(worker)
      } finally {
        await worker.terminate()
        await rm(dir, { recursive: true, force: true })
      }
    },
    { scope: 'worker', timeout: 120_000 },
  ],
  baseURL: async ({ preview, fixedTime }, use) => {
    preview.postMessage({ fixedTime })
    const [url] = await once(preview, 'message')
    try {
      await use(url)
    } finally {
      preview.postMessage('stop')
      await once(preview, 'message')
    }
  },
  page: async ({ page, fixedTime }, use) => {
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    if (fixedTime) await page.clock.setFixedTime(fixedTime)
    await use(page)
    expect(errors, '网页未捕获的异常').toEqual([])
  },
})

export { expect }

export async function openInbox(page) {
  await page.goto('/')
  await page.locator('.login-go').click()
  await expect(page.locator('.mail[data-live]:not([data-arriving])')).toBeVisible({ timeout: 40_000 })
  await expect(page.locator('.login-page')).toHaveCount(0)
  await expect(page.locator('.list .open-message').first()).toBeVisible()
  await page.evaluate(() => document.fonts.ready.then(() => true))
}
