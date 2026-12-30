import { expect, openInbox, test } from './fixtures.mjs'

// Freeze only wall-clock dates. Page stills use the OS reduced-motion
// preference. The joined filter below exercises the moving renderer.
test.use({ fixedTime: Date.parse('2030-06-06T14:30:00+08:00'), reducedMotion: 'reduce' })

async function capture(page, name, surface = '.mail[data-live].optical') {
  await page.mouse.move(0, 0)
  await expect(page.locator(surface)).toBeVisible()
  await page.evaluate(() => document.fonts.ready.then(() => true))
  await expect(page).toHaveScreenshot(name + '.png', {
    animations: 'allow',
    caret: 'hide',
    threshold: 0.1,
    maxDiffPixels: 200,
  })
}

test('登录卡片与邮箱入口', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.login-go')).toBeEnabled()
  await capture(page, 'login', '.login-page.login-optical')
})

test('收件箱、双栏会话与收发详情', async ({ page }) => {
  await openInbox(page)
  await capture(page, 'inbox')
  await page.locator('.list .open-message').first().click()
  await page.getByRole('button', { name: /发给我 · 抄送 2 人/ }).click()
  await expect(page.getByRole('group', { name: '邮件详情' })).toBeVisible()
  await capture(page, 'reader')
})

test('深色模式的外观设置与背景层', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await openInbox(page)
  await page.locator('.preferences').click()
  const panel = page.getByRole('dialog', { name: '设置' })
  await panel.getByRole('radio', { name: '外观' }).click()
  await expect(panel.getByRole('radiogroup', { name: '背景' })).toBeVisible()
  await expect(panel).toHaveAttribute('data-control-optics', '')
  await capture(page, 'settings-dark', '.mail.optical[data-night="true"]')
})

test('写信展开抄送和密送', async ({ page }) => {
  await openInbox(page)
  await page.locator('.dock .compose').click()
  await page.getByRole('button', { name: '抄送和密送' }).click()
  await expect(page.getByRole('combobox', { name: '密送' })).toBeVisible()
  await capture(page, 'compose')
})

test.describe('手机', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })
  test('单栏阅读', async ({ page }) => {
    await openInbox(page)
    await page.locator('.list .open-message').first().tap()
    await expect(page.getByRole('button', { name: /发给我 · 抄送 2 人/ })).toBeVisible()
    await capture(page, 'phone-reader')
  })
})

test('站长后台概览', async ({ page }) => {
  await page.goto('/admin')
  await page.locator('.adm-auth .adm-primary').click()
  await expect(page.locator('.adm-work .adm-content')).toBeVisible()
  await capture(page, 'admin', '.adm.adm-optical')
})

test.describe('液态玻璃', () => {
  test.use({ reducedMotion: 'no-preference' })
  test('全部与未读之间保留水滴连接和折射边缘', async ({ page }) => {
    await openInbox(page)
    await expect(page.locator('.mail.optical .glass-canvas')).toBeVisible()
    const group = page.getByRole('group', { name: '筛选邮件' })
    await group.getByRole('button', { name: '未读', exact: true }).hover()
    await expect(group).toHaveScreenshot('filter-merge.png', {
      animations: 'allow',
      threshold: 0.08,
      maxDiffPixels: 18,
    })
  })
})
