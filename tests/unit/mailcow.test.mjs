import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMailbox, resetMailboxPassword } from '../../server/mailcow/client.mjs'

const domain = {
  name: 'example.test', registration: 'mailcow',
  mailcow: {
    origin: 'https://mail.example.test', apiKey: 'private-api-key', quotaMiB: 2048, inviteCode: 'private-邀请',
  },
}
const account = {
  email: 'a.lin_2-3@example.test', name: '林澈', password: 'private-password', inviteCode: domain.mailcow.inviteCode,
}
const success = { type: 'success', msg: ['mailbox_added', account.email] }
const settings = options => ({ ...domain, mailcow: { ...domain.mailcow, ...options } })
const failure = (code, status) => err => {
  assert.equal(err.code, code)
  assert.equal(err.status, status)
  assert.ok(err.publicMessage)
  assert.doesNotMatch(err.stack + JSON.stringify(err), /private-|@example\.test/)
  if (code === 'REGISTER_UNKNOWN') assert.match(err.publicMessage, /先.*登录/)
  return true
}

// Every request is captured in memory. No real mail server or DNS is used.
test('creation uses only the configured HTTPS endpoint and an explicit payload', async t => {
  const fetcher = t.mock.fn(async () => Response.json([success]))
  const result = await createMailbox(domain, {
    ...account, email: account.email.toUpperCase(), name: ' 林澈 ',
    active: 0, quota: 0, origin: 'https://ignored.example.test', domain: 'ignored.example.test', acl: ['admin'],
  }, fetcher)
  assert.equal(result, undefined)
  assert.equal(fetcher.mock.callCount(), 1)
  const [url, request] = fetcher.mock.calls[0].arguments
  assert.equal(url, 'https://mail.example.test/api/v1/add/mailbox')
  assert.equal(request.method, 'POST')
  assert.equal(request.redirect, 'error')
  assert.ok(request.signal instanceof AbortSignal)
  assert.equal(request.headers['X-API-Key'], domain.mailcow.apiKey)
  assert.equal(request.headers['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(request.body), {
    domain: domain.name, local_part: 'a.lin_2-3', name: account.name, password: account.password,
    password2: account.password, quota: 2048, active: 1, force_pw_update: 0, imap_access: 1, smtp_access: 1,
  })
  assert.ok(!request.body.includes(account.inviteCode))
  assert.ok(!request.body.includes(domain.mailcow.apiKey))
})

test('optional invitations and documented string or array success messages are supported', async t => {
  for (const body of [[{ type: 'success', msg: 'mailbox_added' }], success, { type: 'success', msg: 'Task completed' }]) {
    const fetcher = t.mock.fn(async () => Response.json(body))
    await createMailbox(settings({ inviteCode: '' }), { ...account, inviteCode: undefined }, fetcher)
    assert.equal(fetcher.mock.callCount(), 1)
  }
})

test('invalid invitations, domain mismatches and reserved or malformed names never reach mailcow', async t => {
  const fetcher = t.mock.fn()
  for (const inviteCode of [undefined, {}, '', 'private-错', 'private-邀请 ', 'PRIVATE-邀请']) {
    await assert.rejects(createMailbox(domain, { ...account, inviteCode }, fetcher), failure('INVALID_INVITE', 403))
  }
  for (const email of [
    'some@other.test', 'some@example.test.other', 'some@@example.test', 'test', '@example.test',
    '.name@example.test', 'end-@example.test', 'a b@example.test', 'a+b@example.test', 'a..b@example.test',
    '名字@example.test', 'name@example.test\r\n', 'a'.repeat(65) + '@example.test',
  ]) await assert.rejects(createMailbox(domain, { ...account, email }, fetcher), failure('INVALID', 400))
  for (const local of ['ADMIN', 'Root', 'postmaster', 'abuse', 'security', 'mailer-daemon', 'webmaster']) {
    await assert.rejects(createMailbox(domain, { ...account, email: local + '@example.test' }, fetcher), failure('RESERVED', 400))
  }
  assert.equal(fetcher.mock.callCount(), 0)
})

test('disabled registration or invalid origin, quota or key fails before credentials are transmitted', async t => {
  const fetcher = t.mock.fn()
  await assert.rejects(createMailbox({ ...domain, registration: 'closed' }, account, fetcher), failure('REGISTER_DISABLED', 403))
  for (const options of [
    { origin: 'http://mail.example.test' }, { origin: 'https://private-user@mail.example.test' },
    { origin: 'https://mail.example.test?key=private-data' }, { origin: 'https://mail.example.test/admin' },
    { origin: 'https://127.0.0.1' }, { origin: 'bad URL' }, { quotaMiB: 0 }, { apiKey: '' },
    { apiKey: 'private-key\nheader: invalid' },
  ]) await assert.rejects(createMailbox(settings(options), account, fetcher), failure('REGISTER_UNAVAILABLE', 503))
  assert.equal(fetcher.mock.callCount(), 0)
})

test('HTTP 200 can report failures, including conflicts with a mailbox or alias', async t => {
  for (const [body, code, status] of [
    [[{ type: 'danger', msg: ['object_exists', account.email] }], 'MAILBOX_EXISTS', 409],
    [{ type: 'error', msg: 'object_exists' }, 'MAILBOX_EXISTS', 409],
    [[success, { type: 'danger', msg: ['is_alias', account.email] }], 'MAILBOX_EXISTS', 409],
    [[{ type: 'danger', msg: 'password_complexity' }], 'PASSWORD_POLICY', 400],
    [[{ type: 'danger', msg: ['mailbox_quota_exceeded', 20] }], 'MAILBOX_QUOTA', 503],
    [{ type: 'error', msg: 'private-provider-error' }, 'REGISTER_UNAVAILABLE', 503],
    [[{ type: 'danger', msg: 'domain_not_found' }], 'REGISTER_UNAVAILABLE', 503],
  ]) {
    const fetcher = t.mock.fn(async () => Response.json(body))
    await assert.rejects(createMailbox(domain, account, fetcher), failure(code, status))
    assert.equal(fetcher.mock.callCount(), 1)
  }
})

test('timeouts, redirects and uncertain outcomes never trigger an automatic retry or a compensating write', async t => {
  for (const request of [
    async () => { throw new DOMException('private-timeout', 'TimeoutError') },
    async () => { throw new Error('private-network-error') },
    async () => Response.redirect('https://ignored.example.test/'),
    async () => new Response('private-invalid-response'),
    async () => Response.json([success], { status: 502 }),
    async () => Response.json([]),
    async () => Response.json([{ type: 'success', msg: ['mailbox_added', 'other@example.test'] }]),
    async () => Response.json({ type: 'success', msg: 'private-unknown-result' }),
  ]) {
    const fetcher = t.mock.fn(request)
    await assert.rejects(createMailbox(domain, account, fetcher), failure('REGISTER_UNKNOWN', 502))
    assert.equal(fetcher.mock.callCount(), 1)
  }
})

test('mailcow 找回只使用显式启用的密钥，单次修改一个同域邮箱的密码', async () => {
  const enabled = { ...domain, recovery: { origin: domain.mailcow.origin, apiKey: 'test-recovery' } }
  const reply = { type: 'success', msg: ['mailbox_modified', account.email] }
  let calls = 0
  const fetcher = async (url, options) => {
    calls++
    assert.equal(url, enabled.recovery.origin + '/api/v1/edit/mailbox')
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers['X-API-Key'], enabled.recovery.apiKey)
    assert.deepEqual(JSON.parse(options.body), {
      items: [account.email], attr: { password: account.password, password2: account.password },
    })
    return Response.json([reply])
  }
  await assert.rejects(resetMailboxPassword(domain, account.email, account.password, fetcher), { code: 'MANAGED_PASSWORD' })
  await assert.rejects(resetMailboxPassword(enabled, 'other@unrelated.test', account.password, fetcher), { code: 'MANAGED_PASSWORD' })
  await resetMailboxPassword(enabled, account.email, account.password, fetcher)
  assert.equal(calls, 1)
  for (const response of [[], [reply, reply], [{ type: 'success', msg: ['mailbox_modified', 'other@example.test'] }], null]) {
    let attempts = 0
    await assert.rejects(resetMailboxPassword(enabled, account.email, account.password, async () => {
      attempts++
      if (!response) throw new Error('socket closed')
      return Response.json(response)
    }), { code: 'PASSWORD_UNKNOWN' })
    assert.equal(attempts, 1)
  }
  await assert.rejects(resetMailboxPassword(enabled, account.email, account.password, async () =>
    Response.json([{ type: 'danger', msg: 'password_complexity' }])), { code: 'PASSWORD_POLICY' })
})
