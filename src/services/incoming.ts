import { t as tr } from '../locales/i18n.ts'
import type { Mailbox, Preferences } from '../domain/model.ts'
import type { Snapshot } from './remote.ts'

// UIDNEXT is a lower bound, not an arrival count. Compare only unread INBOX
// rows in the same generation and exclude already applied moves/flag edits.
export function incomingMail(previous: string | undefined, box: Mailbox, snapshot: Snapshot) {
  const [generation, next] = previous?.split(':') ?? []
  const [current, after] = snapshot.inboxCursor?.split(':') ?? []
  if (!generation || generation !== current || !(Number(after) > Number(next)) ||
      box.prefs.notifications === 'off') return []
  const known = new Set(box.messages.map(m => m.id))
  const moved = new Set(box.messages.filter(m => m.folder !== 'sent' && m.internetId).map(m => m.internetId))
  return snapshot.messages.filter(m => {
    const [folder, validity, uid] = m.id.split(':')
    return folder === 'inbox' && validity === generation && Number(uid) >= Number(next) &&
      Number(uid) < Number(after) && m.unread && !known.has(m.id) && !(m.internetId && moved.has(m.internetId))
  })
}

export function arrivalText(prefs: Preferences, rows: Pick<Snapshot['messages'][number], 'from' | 'email' | 'subject'>[]) {
  if (!rows.length) return
  if (!prefs.notificationPreview || rows.length > 1) return tr("收到") + " " + rows.length + " " + tr("封新邮件")
  const item = rows[0]
  const clean = (value: string) => value.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ').trim()
  return clean(item.from || item.email).slice(0, 22) + ' · ' + (clean(item.subject).slice(0, 64) || tr("无主题"))
}

export function desktopAvailable() {
  return typeof Notification !== 'undefined' && Notification.permission === 'granted'
}

export function showDesktop(text: string, account: string, cursor: string) {
  if (!desktopAvailable()) return
  try {
    const note = new Notification(tr("Aeris · 新邮件"), { body: text, tag: account + '/' + cursor })
    note.onclick = () => { window.focus(); note.close() }
    return note
  } catch {
    // Some browsers support only persistent service-worker notifications.
    return
  }
}
