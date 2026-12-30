import type { Draft, Mailbox } from '../domain/model.ts'
import { deliveryError } from '../domain/delivery.ts'
import { restoreFile, storeFile } from './draftProtection.ts'
import type { Envelope } from './remote.ts'

type Header = Pick<Draft, 'date' | 'to' | 'cc' | 'bcc' | 'subject' | 'hasFiles'> & { remoteId: string }
export type DraftPage = { supported: boolean; scope?: string; readOnly?: boolean; truncated?: boolean; drafts: Header[] }
export type IncomingDraft = Header & Pick<Draft, 'body' | 'html' | 'inReplyTo'> & Pick<Envelope, 'files'>

export function draftRows(local: Draft[], page?: DraftPage): Draft[] {
  if (!page?.drafts.length) return local
  const known = new Set(local.map(d => d.imap?.remoteId))
  const ids = new Set(local.map(d => d.id))
  const drafts = [...local]
  // X-Aeris-Draft belongs to the message author. Only the mailbox-scoped
  // revision returned by the server is a safe identity for a list row.
  for (const { remoteId, date, to, cc, bcc, subject, hasFiles } of page.drafts) {
    if (known.has(remoteId)) continue
    known.add(remoteId)
    let id = 'imap-' + remoteId
    while (ids.has(id)) id += '-1'
    drafts.push({ id, date, to, cc, bcc, subject, hasFiles, body: '', files: [], mode: 'new',
      imap: { state: 'synced', remoteId, scope: page.scope }, envelopeOnly: true })
  }
  return drafts.sort((a, b) => b.date - a.date)
}

export function readDraft(id: string, data: IncomingDraft, page?: DraftPage): Draft {
  const { remoteId, date, to, cc, bcc, subject, body, html, inReplyTo, files } = data
  return { id, date, to, cc, bcc, subject, body, html, inReplyTo, files: files.map(restoreFile),
    mode: 'new', imap: page?.readOnly ? undefined : { state: 'synced', remoteId, scope: page?.scope } }
}

export async function draftPayload({ id, date, to, cc, bcc, subject, body, html, inReplyTo, files }: Draft) {
  return { id, date, to, cc, bcc, subject, body, html, inReplyTo, files: await Promise.all(files.map(storeFile)) }
}

export function incompleteAddresses(draft: Draft) {
  return !!(draft.to.trim() || draft.cc?.trim() || draft.bcc?.trim()) && !!deliveryError(draft)
}

export function stageDraft(current: Mailbox, draft: Draft, writable: boolean): Draft {
  const prior = current.drafts.find(d => d.id === draft.id) ?? draft
  const link = prior.imap
  if (!writable || current.prefs.syncDrafts === false) return { ...draft, imap: undefined }
  if (link?.state === 'conflict' || link?.state === 'uncertain') return { ...draft, imap: link }
  return { ...draft, imap: { state: 'queued', remoteId: link?.remoteId, scope: link?.scope } }
}

// The user may keep typing during APPEND. Advance just the pointer, and
// keep the newer text queued for a replacement of the acknowledged UID.
export function acknowledgeDraft(current: Draft, sent: Draft, remoteId: string, scope: string): Draft {
  if (current.id !== sent.id || current.imap?.state !== 'queued' ||
    current.imap.remoteId !== sent.imap?.remoteId) return current
  return { ...current, imap: { state: current === sent ? 'synced' : 'queued', remoteId, scope } }
}

export function reconcileDrafts(local: Draft[], page: DraftPage, editing?: string) {
  if (!page.supported || !page.scope || page.truncated || page.readOnly) return local
  const known = new Set(page.drafts.map(d => d.remoteId))
  // Only retire an acknowledged cache entry. Never discard dirty text or
  // an editor still on screen if another client replaced or sent its UID.
  return local.flatMap<Draft>(d => {
    if (d.imap?.state !== 'synced' || !d.imap.remoteId || known.has(d.imap.remoteId)) return [d]
    return d.id === editing || d.imap.scope !== page.scope ? [{ ...d, imap: { state: 'conflict' } }] : []
  })
}
