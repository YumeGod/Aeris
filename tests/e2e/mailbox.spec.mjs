import { expect, openInbox, test } from './fixtures.mjs'

test('归档后快捷键撤销，列表选中状态和阅读窗一起恢复', async ({ page }) => {
  await openInbox(page)
  const reader = page.getByRole('region', { name: '邮件正文' })
  const row = page.locator('.list .row').filter({ hasText: '开场的三十秒' })
  await row.locator('.open-message').click()
  await reader.getByRole('button', { name: '归档邮件' }).click()
  await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeVisible()
  await expect(row).toHaveCount(0)
  await page.keyboard.press('Control+z')
  await expect(row).toHaveAttribute('aria-current', 'true')
  await expect(reader.getByRole('heading', { level: 1 })).toContainText('开场的三十秒')
  await page.keyboard.press('Escape')
  await expect(row.locator('.open-message')).toBeFocused()
})
