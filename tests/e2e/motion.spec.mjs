import { expect, openInbox, test } from './fixtures.mjs'

// The toolbar uniforms are reused by the inbox (layer 2) and reader (4).
// Read the final draw, including cached uniforms, without changing the render loop.
async function droplets(page, prefix, layer) {
  return page.locator('.mail.optical .glass-canvas').evaluateHandle(
    (canvas, { prefix, layer }) => {
      const gl = canvas.getContext('webgl')
      const program = gl.getParameter(gl.CURRENT_PROGRAM)
      const uniform = name => {
        const location = gl.getUniformLocation(program, name)
        if (!location) throw new Error('缺少玻璃参数 ' + name)
        return () => gl.getUniform(program, location)
      }
      const pass = uniform('layer')
      // The dock retains the active inbox as an anchor. Other surfaces leave
      // a temporary remnant on the previous row or button.
      const dock = prefix === 'dock'
      const light = uniform(dock ? 'glideAlpha' : prefix + 'dropLight')
      const shape = uniform(dock ? 'lensShape' : prefix + 'dropShape')
      const fixed = uniform(dock ? 'chosen' : prefix + 'dropFixed')
      const moving = uniform(dock ? 'glide' : prefix + 'dropCursor')
      const axis = prefix === 'rail' ? 0 : 1
      return () => {
        const [tail, tip] = dock ? light().reverse() : light()
        const visible = pass() === layer
        // Both lobes must be visible, with a nonzero neck and separate centers.
        return {
          settled: visible && (dock ? tip > 0.25 : tail === 0 && tip > 0.6),
          connected: visible && tail > 0.05 && tip > 0.1 && shape()[3] > 1 && moving()[axis] > fixed()[axis] + 2,
          clear: (dock || tail === 0) && tip === 0,
        }
      }
    },
    { prefix, layer },
  )
}

async function handoff(page, first, second, prefix, layer) {
  const read = await droplets(page, prefix, layer)
  await first.hover()
  await page.waitForFunction(sample => sample().settled, read)
  // Arm the observer before moving so even a brief overlap is captured.
  await Promise.all([page.waitForFunction(sample => sample().connected, read), second.hover()])
  await page.waitForFunction(sample => sample().settled, read)
  await page.mouse.move(1, 1)
  await page.waitForFunction(sample => sample().clear, read)
  await read.dispose()
}

test('侧栏、邮件行与两组工具栏的水滴会交接、分离并在离开后消散', async ({ page }) => {
  await openInbox(page)
  await expect(page.locator('.mail.optical .glass-canvas'), '邮箱必须启用 WebGL 玻璃').toBeVisible()
  const dock = page.locator('.dock')
  await test.step('收件箱与星标邮件', () =>
    handoff(page, dock.locator('.nav-inbox'), dock.locator('.nav-starred'), 'dock', 2))
  const rows = page.locator('.list .open-message')
  await test.step('相邻邮件', () => handoff(page, rows.nth(0), rows.nth(1), 'mail', 2))
  const inbox = page.locator('.inbox-tools')
  await test.step('同步与批量选择', () =>
    handoff(page, inbox.locator('.mail-connection'), inbox.locator('.batch-toggle'), 'rail', 2))
  await rows.first().click()
  const tools = page.locator('.front .tools')
  await test.step('归档与移至回收站', () =>
    handoff(
      page,
      tools.getByRole('button', { name: '归档邮件' }),
      tools.getByRole('button', { name: '移至回收站' }),
      'rail',
      4,
    ))
})

test('收件箱按压缩小 1.8%，减少动态效果时保留操作并取消按压', async ({ page }) => {
  await openInbox(page)
  const folder = page.locator('.current-folder')
  const resting = await folder.evaluate(button => getComputedStyle(button).scale)
  for (const reducedMotion of ['no-preference', 'reduce']) {
    await page.emulateMedia({ reducedMotion })
    await folder.hover()
    await page.mouse.down()
    await expect(folder).toHaveCSS('scale', reducedMotion === 'reduce' ? resting : '0.982')
    if (reducedMotion === 'reduce') {
      expect(await folder.evaluate(el => el.getAnimations().some(a => a.transitionProperty === 'scale'))).toBe(false)
    }
    await page.mouse.up()
    await expect(folder).toHaveAttribute('aria-expanded', 'true')
    await expect(folder).toHaveCSS('scale', resting)
    await page.keyboard.press('Escape')
    await expect(folder).toHaveAttribute('aria-expanded', 'false')
  }
})
