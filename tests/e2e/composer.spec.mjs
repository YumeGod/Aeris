import { expect, openInbox, test } from './fixtures.mjs'

test('回车确认联系人，收起后从草稿箱重开仍保留收件人、主题和正文', async ({ page }) => {
  await openInbox(page)
  await page.getByRole('button', { name: '写邮件', exact: true }).click()
  const to = page.getByRole('combobox', { name: '收件人' })
  const contact = page.getByRole('button', { name: '编辑收件人 林乔 lin.qiao@yumegod.com' })
  const subject = page.getByRole('textbox', { name: '主题' })
  const body = page.getByRole('textbox', { name: '正文' })
  await to.fill('lin.qiao')
  await expect(page.getByRole('option', { name: /lin\.qiao@yumegod\.com/ })).toBeVisible()
  await to.press('Enter')
  await expect(contact).toBeVisible()
  await expect(to).toBeFocused()
  await subject.fill('确认片尾配乐')
  await body.fill('最后一段保留海浪声。')

  await page.getByRole('button', { name: '返回并收起' }).click()
  // The closing editor stays mounted during its glass exit animation.
  await expect(page.locator('.am-compose')).toHaveCount(0)
  await page.getByRole('button', { name: '草稿箱', exact: true }).click()
  await page.getByRole('button', { name: /确认片尾配乐/ }).click()
  await expect(contact).toBeVisible()
  await expect(subject).toHaveValue('确认片尾配乐')
  await expect(body).toHaveText('最后一段保留海浪声。')
})
