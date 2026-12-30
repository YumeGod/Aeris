import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changeMailboxPassword, verifyMailboxOwner } from '../../server/mailcow/password.mjs'

const origin = 'https://mail.example.test'
const email = 'lin@example.test'
const current = 'private-current&=+'
const next = 'private-next 密码&=+'
const first = 'a'.repeat(64)
const second = 'b'.repeat(64)
const session = 'private-session-'.repeat(2)
const cookie = value => 'MCSESSID=' + value + '; Path=/; Secure; HttpOnly'
// Static fragments of mailcow's user_index.twig, base.twig and tab-user-auth.twig.
const csrf = token => `<script>$('<input type="hidden" value="${token}">').attr('name', 'csrf_token').appendTo('form');</script>`
const login = `<form method="post"><input name="login_user" type="text"><input name="pass_user" type="password"></form>${csrf(first)}`
const user = `<script>var mailcow_cc_role = 'user';</script><b class="username-lia">${email}</b>
  <a class="btn btn-secondary" href="#pwChangeModal" data-bs-toggle="modal">Change password</a>${csrf(second)}`
const html = (text, headers) => new Response(text, { headers: { 'content-type': 'text/html', ...headers } })
const result = (target = email) => Response.json([{ type: 'success', msg: ['mailbox_modified', target] }])

// No network. Record even unexpected requests so a caught fetch error cannot mask a bad target.
function fixture({ location = '/user', loginResult, page = user, write = result, ensureActive = () => {} } = {}) {
  const calls = []
  const fetcher = async (url, init = {}) => {
    const headers = new Headers(init.headers)
    const form = new URLSearchParams(init.body)
    const route = (init.method ?? 'GET') + ' ' + new URL(url).pathname
    calls.push({ url: String(url), route, form, headers, redirect: init.redirect })
    if (route === 'GET /') return html(login, { 'set-cookie': cookie(session + '1') })
    if (route === 'POST /' && form.has('logout')) return new Response(null, { status: 302 })
    if (route === 'POST /') return loginResult ?? new Response(location === '/SOGo/so/' ? null : '', {
      status: 302, headers: { location, 'set-cookie': cookie(session + '2') },
    })
    if (route === 'GET /user') return html(page)
    if (route === 'POST /api/v1/edit/self') return write()
    throw new Error('Unexpected request')
  }
  const run = () => changeMailboxPassword(origin, email, current, next, ensureActive, fetcher)
  const writes = () => calls.filter(c => c.route === 'POST /api/v1/edit/self')
  return { calls, run, writes, verify: () => verifyMailboxOwner(origin, email, current, ensureActive, fetcher) }
}

const rejected = code => error => {
  if (code) assert.equal(error.code, code)
  assert.doesNotMatch(error.stack + JSON.stringify(error), /private-|@example\.test|a{64}|b{64}/)
  return true
}

test('域名改密使用隔离的用户会话、轮换后的 Cookie 与 CSRF，最后退出临时会话', async () => {
  for (const location of ['/user', '/SOGo/so/']) {
    const { calls, run } = fixture({ location })
    await run()
    assert.deepEqual(calls.map(c => c.route), ['GET /', 'POST /', 'GET /user', 'POST /api/v1/edit/self', 'POST /'])
    for (const c of calls) {
      assert.equal(c.url, origin + c.route.split(' ')[1])
      assert.ok(['manual', 'error'].includes(c.redirect))
      assert.equal(c.headers.has('x-api-key'), false)
      assert.equal(c.headers.has('authorization'), false)
    }
    const [start, auth, profile, edit, end] = calls
    assert.equal(start.headers.get('cookie'), null)
    assert.equal(auth.headers.get('cookie'), 'MCSESSID=' + session + '1')
    assert.equal(auth.form.get('login_user'), email)
    assert.equal(auth.form.get('pass_user'), current)
    assert.equal(auth.form.get('csrf_token'), first)
    for (const c of [profile, edit, end]) assert.equal(c.headers.get('cookie'), 'MCSESSID=' + session + '2')
    assert.equal(edit.form.get('items'), 'null')
    assert.equal(edit.form.get('csrf_token'), second)
    assert.deepEqual(JSON.parse(edit.form.get('attr')), { user_old_pass: current, user_new_pass: next, user_new_pass2: next })
    assert.ok(end.form.has('logout'))
  }
})

test('旧密码错误、重定向到外站、双因素验证或缺少正确用户身份时不提交新密码', async () => {
  for (const [options, code] of [
    [{ loginResult: html(login) }, 'CURRENT_PASSWORD'],
    [{ location: 'https://other.example.test/user' }],
    [{ loginResult: html('<div id="ConfirmTFAModal"></div>' + csrf(first)) }, 'PASSWORD_RESTRICTED'],
    [{ page: user.replace(email, 'other@example.test') }],
    [{ page: user.replace("'user'", "'admin'") }],
    [{ page: user.replace('#pwChangeModal', '#other') }],
    [{ page: user.replace(csrf(second), '') }],
  ]) {
    const { calls, run, writes } = fixture(options)
    await assert.rejects(run(), rejected(code))
    assert.equal(writes().length, 0)
    for (const c of calls) {
      assert.equal(new URL(c.url).origin, origin)
      assert.ok(![...c.form.values()].some(v => v.includes(next)))
    }
  }
})

test('原会话在用户验证期间失效时终止写入', async () => {
  const { calls, run, writes } = fixture({ ensureActive() {
    if (calls.some(c => c.route === 'GET /user')) throw Object.assign(new Error('expired'), { code: 'DISCONNECTED' })
  } })
  await assert.rejects(run(), rejected('DISCONNECTED'))
  assert.equal(writes().length, 0)
})

test('区分密码策略与结果不明，丢失回执不重发，错误不回显上游内容', async () => {
  for (const [write, code = 'PASSWORD_UNKNOWN'] of [
    [() => Response.json([{ type: 'danger', msg: 'password_complexity', log: [next] }]), 'PASSWORD_POLICY'],
    [() => Response.json([{ type: 'danger', msg: 'access_denied' }]), 'CURRENT_PASSWORD'],
    [() => { throw new Error('private-network-error') }],
    [() => new Response('private-unexpected-response')],
    [() => Response.json([])],
    [() => result('other@example.test')],
    [() => new Response(null, { status: 502 })],
  ]) {
    const { run, writes } = fixture({ write })
    await assert.rejects(run(), rejected(code))
    assert.equal(writes().length, 1)
  }
})

test('签发自有域名恢复密钥前只验证邮箱本人身份，遇到额外验证时停止', async () => {
  const ok = fixture()
  await ok.verify()
  assert.deepEqual(ok.calls.map(c => c.route), ['GET /', 'POST /', 'GET /user', 'POST /'])
  const wrong = fixture({ page: user.replace(email, 'someone@example.test') })
  await assert.rejects(wrong.verify(), rejected('PASSWORD_UNAVAILABLE'))
  const restricted = fixture({ loginResult: html('<div id="ConfirmTFAModal"></div>') })
  await assert.rejects(restricted.verify(), rejected('PASSWORD_RESTRICTED'))
  assert.equal(restricted.writes().length, 0)
})
