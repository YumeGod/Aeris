import { expect, openInbox, test } from './fixtures.mjs'

test('写信工具的水滴随键盘焦点交接，展开格式栏后两组操作保持独立', async ({ page }, testInfo) => {
  await openInbox(page)
  await page.getByRole('button', { name: '写邮件', exact: true }).click()
  const tools = page.getByRole('group', { name: '写信工具' })
  const button = name => tools.getByRole('button', { name, exact: true })
  await expect(tools).toHaveAttribute('data-glass-flow', 'commands')
  await button('插入图片').hover()

  // The same focus handoff drives shader uniforms and the CSS fallback.
  const read = await tools.evaluateHandle((strip, fallback) => {
    if (fallback) {
      const strength = key => Number(strip.style.getPropertyValue(key))
      return () => [strength('--wake-strength'), strength('--lens-strength')]
    }
    const gl = document.querySelector('[data-glass-part="canvas"]').getContext('webgl')
    const program = gl.getParameter(gl.CURRENT_PROGRAM)
    const light = gl.getUniformLocation(program, 'raildropLight')
    const layer = gl.getUniformLocation(program, 'layer')
    return () => (gl.getUniform(program, layer) === 4 ? gl.getUniform(program, light) : [0, 0])
  }, testInfo.project.name === 'fallback')
  const settled = sample => {
    const [wake, lens] = sample()
    return wake === 0 && lens > 0.6
  }
  await page.waitForFunction(settled, read)
  // Keep the pointer on the old button. Only the keyboard moves to the link.
  await Promise.all([
    page.waitForFunction(sample => {
      const [wake, lens] = sample()
      return wake > 0.05 && lens > 0.1
    }, read),
    button('插入图片').press('ArrowRight'),
  ])
  await expect(button('插入链接')).toBeFocused()
  await page.waitForFunction(settled, read)
  await read.dispose()

  await button('文字格式').press('Enter')
  const format = page.getByRole('group', { name: '正文格式' })
  await expect(format).toHaveAttribute('data-glass-flow', 'multiple')
  await expect(format.getByRole('button', { name: '清除格式' })).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await expect(button('添加附件')).toBeFocused()
})

test('双栏换信时连接处留下余波，静止后重新贴合', async ({ page }, testInfo) => {
  await openInbox(page)
  const rows = page.locator('.list .open-message')
  await rows.first().click()
  const fallback = testInfo.project.name === 'fallback'
  await expect(page.locator(fallback ? '.mail.joined:not(.optical)' : '.mail.optical')).toBeVisible()
  const read = await page.locator('.mail').evaluateHandle((mail, fallback) => {
    const row = mail.querySelector('[data-glass-part="selection"]')
    const pane = mail.querySelector('[data-glass-part="front"]')
    const outline = mail.querySelector('[data-glass-part="outline"] path')
    const echo = mail.querySelector('[data-glass-part="echo"]')
    const gl = !fallback && mail.querySelector('.glass-canvas').getContext('webgl')
    const program = gl && gl.getParameter(gl.CURRENT_PROGRAM)
    const uniform = name => gl.getUniform(program, gl.getUniformLocation(program, name))
    return () => {
      const selected = mail.querySelector('.row[aria-current=true]')
      const aligned = selected && Math.abs(selected.getBoundingClientRect().top - row.getBoundingClientRect().top) < 1
      const joined = gl ? uniform('bond') >= 0.99 : outline.getBBox().width > pane.getBoundingClientRect().width
      const wave = gl ? uniform('echo')[3] : Number(echo.getAttribute('opacity'))
      return { settled: aligned && joined && !wave && !mail.querySelector('[data-folding]'), wave }
    }
  }, fallback)
  await page.waitForFunction(sample => sample().settled, read)
  await Promise.all([page.waitForFunction(sample => sample().wave > 0, read), rows.nth(1).click()])
  await expect(rows.nth(1)).toHaveAttribute('aria-current', 'true')
  await page.waitForFunction(sample => sample().settled, read)
  await read.dispose()
})
