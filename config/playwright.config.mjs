import { defineConfig } from '@playwright/test'

const chromium = {
  browserName: 'chromium',
  channel: 'chromium',
}

export default defineConfig({
  testDir: '../tests/e2e',
  outputDir: '../test-results',
  workers: 1,
  forbidOnly: !!process.env.CI,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  updateSnapshots: 'none',
  snapshotPathTemplate: '{testDir}/baselines/{arg}{ext}',
  use: {
    actionTimeout: 15_000,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    viewport: { width: 1220, height: 810 },
    colorScheme: 'light',
    reducedMotion: 'no-preference',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', testIgnore: '**/visual.spec.mjs', use: chromium },
    { name: 'webkit', testIgnore: '**/visual.spec.mjs', use: { browserName: 'webkit' } },
    {
      name: 'fallback',
      testIgnore: ['**/motion.spec.mjs', '**/visual.spec.mjs'],
      use: { browserName: 'chromium', launchOptions: { args: ['--disable-webgl'] } },
    },
    { name: 'visual', testMatch: '**/visual.spec.mjs', use: chromium },
  ],
})
