import { randomBytes } from 'node:crypto'
import { createVacation } from '../mailcow/vacation.mjs'
import { assert, error, expired, field, reply } from './http.mjs'
import { closed } from './sessions.mjs'

const factorActions = ['begin', 'confirm', 'disable', 'rotate'].map(action => 'account/factor-' + action)
export const privateActions = ['account/migrate', 'account/password', 'account/recovery-key', 'account/remove']
export const accountActions = [
  ...privateActions, ...factorActions, 'account/vacation', 'account/alerts', 'account/recover',
  'account/devices', 'account/revoke', 'account/rename',
]

export function createAccountActions({ hosted, managed, sessions, open, isSending, allowRequest }) {
  const { security, invalidate, disconnectOthers, userEvent } = sessions
  const directory = hosted?.policy && hosted.vault.admin
  const vacation = createVacation(hosted?.policy?.domain, hosted?.vacationFetch)

  function deviceList(id, entry) {
    const devices = []
    for (const box of sessions.mailboxes(id)) {
      if (box.closing) continue
      devices.push({ id: box.device, current: box === entry, label: box.label,
        createdAt: box.createdAt, lastActiveAt: box.last })
    }
    const { history, recovery } = managed.identity(entry.email)
    return { devices: devices.sort((a,b) => Number(b.current) - Number(a.current) || b.lastActiveAt - a.lastActiveAt),
      ...(security && { factor:security.status(entry.email), alerts:security.alerts(entry.email) }),
      history: history ?? [], recovery: managed.recoveryAllowed(entry.email),
      hasRecovery: recovery?.expires > Date.now(), oauthVerified: entry.oauthVerifiedUntil > Date.now() }
  }

  // Recovery runs before authentication, outside the mailbox queue.
  async function recover(data, res) {
    let target
    try {
      const result = await managed.recover(data, addr => {
        target = addr
        allowRequest('recover/' + addr, 6)
      }, account => {
        invalidate(target)
        disconnectOthers(null, account)
      })
      userEvent('用户自助找回密码', target)
      return reply(res, 200, result)
    } catch (err) {
      userEvent('密码找回未成功', target, true)
      if (err.code === 'BAD_LOGIN') throw error('邮箱地址或恢复密钥无效，或密钥已过期。', 400, 'RECOVERY_INVALID')
      throw err
    }
  }

  async function password(data, client, entry, res) {
    const id = data.account
    const { session } = client
    const key = randomBytes(32).toString('hex')
    const active = () => !res.destroyed && client.current() &&
      session.boxes.get(id) === entry && !entry.closing
    try {
      await managed.changePassword(entry.email, data, () => { if (!active()) throw expired() },
        () => entry.oauthVerifiedUntil > Date.now())
      invalidate(entry.email)
      userEvent('用户修改密码', id)
      entry.oauthVerifiedUntil = 0
    } catch (err) {
      userEvent('修改密码未成功', id, true)
      // A lost response after submitting a remote change is not safe to retry.
      if (err.code === 'PASSWORD_UNKNOWN') {
        invalidate(entry.email)
        disconnectOthers(null, id)
      }
      throw err
    }
    disconnectOthers(active() ? session : null, id)
    if (!active()) return { changed: true, relogin: true }
    if (entry.profile.passwordMode === 'mailbox') {
      // Both transports captured the previous secret. Swap them inside
      // the mailbox queue so an in-flight SMTP delivery finishes first.
      let replacement
      try { replacement = await open(entry.profile, { password: data.newPassword }) }
      catch { /* The password changed even if the new connection failed. */ }
      if (!replacement || !active()) {
        if (replacement) void replacement.close().catch(() => {})
        if (!entry.closing && session.boxes.get(id) === entry) {
          session.boxes.delete(id)
          void closed(entry)
        }
        return { changed: true, relogin: true }
      }
      const old = entry.mail
      entry.mail = replacement
      managed.rememberDomain(replacement, data.newPassword)
      void old.close().catch(() => {})
    }
    client.rotate(key)
    return { changed: true }
  }

  async function update(op, data, session, entry, ensureActive, { cookies, ip, origin, port }) {
    const id = data.account
    if (op === 'account/vacation') {
      ensureActive()
      if (!entry.profile?.passwordMode) throw error('自动回复仅适用于自有域名邮箱。', 403)
      return vacation(entry.email, data.settings, ensureActive)
    }
    if (op === 'account/alerts') {
      assert(security && (data.seen === undefined || (Array.isArray(data.seen) && data.seen.length <= 12 &&
        data.seen.every(id=>typeof id === 'string' && /^[a-f0-9]{24}$/.test(id)))))
      return { alerts: security.alerts(entry.email, data.seen) }
    }
    if (factorActions.includes(op)) {
      assert(security)
      return security.change(op.slice('account/factor-'.length), entry, data, ensureActive, session, ip)
    }
    if (op === 'account/migrate') {
      ensureActive()
      const browser = randomBytes(32).toString('hex')
      const result = await managed.startMigration(entry, data, ensureActive, origin, port, browser, () => {
        if (security?.status(entry.email).enabled) security.proof(entry.email, data.code, ip)
      })
      ensureActive()
      if (result.url) cookies.setFlow(browser)
      return result
    }
    if (op === 'account/devices' || op === 'account/revoke') {
      if (op === 'account/revoke') {
        assert(data.device === 'others' || (field(data.device, 32) && /^[a-f0-9]{32}$/.test(data.device) && data.device !== entry.device))
        disconnectOthers(session, id, data.device)
      }
      return deviceList(id, entry)
    }
    if (op === 'account/rename') {
      assert(field(data.name, 128) && data.name.trim() && data.name.isWellFormed(), '请检查显示名称。')
      const name = data.name.trim()
      managed.identity(entry.email, { name })
      const user = directory?.account(id)
      if (user) directory.user({ ...user, name })
      for (const other of sessions.mailboxes(id)) {
        other.profile = { ...other.profile, name }
        other.mail.setName?.(name)
      }
      return { name }
    }
    if (op === 'account/remove' || op === 'account/recovery-key') {
      const remove = op === 'account/remove'
      const result = await managed.manage(entry, data, remove, () => {
        if (remove && isSending(id)) throw error('邮件正在发送，请稍后再移除。', 409, 'CONFLICT')
        ensureActive()
      }, () => {
        if (security?.status(entry.email).enabled) security.proof(entry.email, data.code, ip)
      })
      if (remove) {
        invalidate(entry.email)
        disconnectOthers(null, id)
        userEvent('用户移除账户资料', id)
        sessions.clearReceipts(id, entry.email)
      } else userEvent('用户生成恢复密钥', id)
      return result
    }
    throw error('请求参数不完整，请检查后重试。')
  }

  return { recover, password, update }
}
