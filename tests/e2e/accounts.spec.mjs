import { expect, openInbox, test } from './fixtures.mjs'

test('切换邮箱后独立保留阅读和写信状态', async ({ page }) => {
  await openInbox(page)
  const accounts = page.locator('.dock .account')
  const switchTo = async email => {
    await accounts.click()
    await page.locator('.pop-accounts').getByRole('button').filter({ hasText: email }).click()
    await expect(accounts).toContainText(email)
  }

  await page.locator('.dock .compose').click()
  const subject = page.getByRole('textbox', { name: '主题' })
  await subject.fill('只属于第一个邮箱的草稿')
  await accounts.click()
  await page.getByRole('button', { name: '连接新邮箱' }).click()
  const dialog = page.getByRole('dialog', { name: '添加邮箱' })
  await dialog.getByRole('textbox', { name: '邮箱账号' }).fill('lin.qiao')
  // The isolated preview seeds the second mailbox and pre-fills its password.
  await dialog.getByRole('button', { name: '登录', exact: true }).click()
  await expect(accounts).toContainText('lin.qiao@yumegod.com')
  await expect(subject).toHaveCount(0)

  await page.locator('.list .open-message').first().click()
  const heading = page.locator('.front h1.remote-subject')
  await expect(heading).toBeVisible()
  const title = await heading.innerText()
  await switchTo('yume@yumegod.com')
  await expect(subject).toHaveValue('只属于第一个邮箱的草稿')
  await switchTo('lin.qiao@yumegod.com')
  await expect(heading).toHaveText(title)
  await expect(subject).toHaveCount(0)
})
