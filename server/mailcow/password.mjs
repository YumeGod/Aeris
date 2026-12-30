// mailcow's user operation is session-based. Its provisioning key authorizes
// administrator actions and must never be used to change a user's password.
const fail = (code, status, publicMessage) => Object.assign(new Error(publicMessage), { code, status, publicMessage })
const unavailable = () => fail('PASSWORD_UNAVAILABLE', 503, '暂时无法验证邮箱身份，请稍后重试或联系管理员。')
const uncertain = () => fail('PASSWORD_UNKNOWN', 502, '未收到修改结果，请先用新密码重新登录确认。')
const incorrect = () => fail('CURRENT_PASSWORD', 401, '当前密码不正确。')
const restricted = () => fail('PASSWORD_RESTRICTED', 403, '此账户需要额外的身份验证，请联系管理员。')
const loginForm = page => /name=["']login_user["']/.test(page) && /name=["']pass_user["']/.test(page)

// Read only the controls used by the upstream forms. Never execute, embed,
// log or forward any part of the upstream page to the browser.
function csrf(page) {
  const token = /<input type="hidden" value="([a-f0-9]{64})">['"]\)\.attr\(['"]name['"],\s*['"]csrf_token['"]\)/.exec(page)
  if (!token) throw unavailable()
  return token[1]
}
function sameAccount(text, email) {
  return typeof text === 'string' &&
    text.replaceAll('&#039;', "'").replaceAll('&#39;', "'").replaceAll('&amp;', '&').toLowerCase() === email
}
async function read(response, limit) {
  if (!response.body) return ''
  const chunks = []
  for await (const part of response.body) {
    limit -= part.length
    if (limit < 0) throw unavailable()
    chunks.push(part)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function checkResult(result, email) {
  const rows = Array.isArray(result) ? result : [result]
  if (rows.length !== 1) throw uncertain()
  const row = rows[0]
  const [code, target] = Array.isArray(row?.msg) ? row.msg : [row?.msg]
  if (row?.type === 'success' && code === 'mailbox_modified' && sameAccount(target, email)) return
  if (row?.type === 'danger') {
    if (code === 'password_complexity' || code === 'password_mismatch')
      throw fail('PASSWORD_POLICY', 400, '新密码不符合邮箱的密码规则，请换一个更强的密码。')
    if (code === 'access_denied') throw incorrect()
    if (code === 'session_token' || code === 'session_ua') throw unavailable()
  }
  throw uncertain()
}

export function changeMailboxPassword(origin, email, current, next, ensureActive, fetcher = fetch) {
  return authenticatedUser(origin, email, current, ensureActive, fetcher, { next })
}

// Issuing a key capable of resetting the mailbox password requires the
// owner's web login. IMAP/SMTP app credentials alone must not suffice.
export function verifyMailboxOwner(origin, email, current, ensureActive, fetcher = fetch) {
  return authenticatedUser(origin, email, current, ensureActive, fetcher)
}

async function authenticatedUser(origin, email, current, ensureActive, fetcher, change) {
  // Only the validated administrator-configured HTTPS origin can receive credentials.
  if (!/^https:\/\/[a-z0-9.-]+\.[a-z][a-z0-9-]*$/.test(origin) || new URL(origin).origin !== origin)
    throw unavailable()
  const deadline = AbortSignal.timeout(20_000)
  let cookie, token

  async function send(path, fields, signal = deadline) {
    const response = await fetcher(origin + path, {
      method: fields ? 'POST' : 'GET', redirect: 'manual', cache: 'no-store', signal,
      headers: {
        'User-Agent': 'Aeris Webmail', ...(cookie && { Cookie: cookie }),
        ...(fields && { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' }),
      },
      body: fields ? new URLSearchParams({ ...fields, csrf_token: token }) : undefined,
    })
    if (response.redirected) throw unavailable()
    for (const header of response.headers.getSetCookie()) {
      const pair = header.split(';', 1)[0]
      if (pair.startsWith('MCSESSID=')) {
        if (!/^MCSESSID=[a-zA-Z0-9,-]{16,256}$/.test(pair)) throw unavailable()
        cookie = pair
      }
    }
    return response
  }

  async function page(path, fields) {
    let response, html
    try {
      response = await send(path, fields)
      html = await read(response, 2 * 1024 ** 2)
    } catch { throw unavailable() }
    if (response.status === 429) throw fail('RATE_LIMIT', 429, '操作过于频繁，请稍后再试。')
    if (!cookie) throw unavailable()
    if (fields && [302, 303].includes(response.status)) {
      const location = response.headers.get('location')
      if (location === '/' || location === origin + '/') throw restricted()
      if (['/user', '/SOGo/so/'].some(target => location === target || location === origin + target)) return
      throw unavailable()
    }
    if (!response.ok) throw unavailable()
    if (fields) {
      if (/id=["'](?:ConfirmTFAModal|pending_tfa_tab_\w+)["']/.test(html)) throw restricted()
      if (loginForm(html)) throw incorrect()
      throw unavailable()
    }
    token = csrf(html)
    return html
  }

  try {
    if (!loginForm(await page('/'))) throw unavailable()
    ensureActive()
    await page('/', { login_user: email, pass_user: current })
    const account = await page('/user')
    const identity = /<b class=["']username-lia["']>([^<]+)<\/b>/.exec(account)
    if (!/\bvar mailcow_cc_role\s*=\s*['"]user['"]/.test(account) ||
        !sameAccount(identity?.[1], email) || !/href=["']#pwChangeModal['"]/.test(account)) throw unavailable()

    // Last local session check before the only write. The server rechecks
    // the old mailbox password and applies its own password policy.
    ensureActive()
    if (!change) return
    const { next } = change
    let result
    try {
      const response = await send('/api/v1/edit/self', {
        items: 'null',
        attr: JSON.stringify({ user_old_pass: current, user_new_pass: next, user_new_pass2: next }),
      })
      const text = await read(response, 64 * 1024)
      if (!response.ok) throw uncertain()
      result = JSON.parse(text)
    } catch { throw uncertain() }
    checkResult(result, email)
  } finally {
    // Do not let a slow logout delay revocation of old Aeris sessions.
    if (cookie && token) void send('/', { logout: '1' }, AbortSignal.timeout(3000))
      .then(response => response.body?.cancel()).catch(() => {})
  }
}
