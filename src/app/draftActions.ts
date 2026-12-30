import type { RefObject } from 'react'
import { serverText, t as tr } from '../locales/i18n'
import { newDraft, saveDraft, type Session } from '../domain/mail'
import type { Draft, Mailbox, Message } from '../domain/model'
import type { useAgenda } from '../features/agenda/useAgenda'
import { runtime } from '../services/persistence'
import type { useMailbox } from './useMailbox'
import type { Notice } from './useMailboxAlerts'
import type { useMailboxSession } from './useMailboxSession'
import { deliveryError } from '../domain/delivery'
import { errorText, type useWebmail } from './useWebmail'

interface DraftOptions {
  store: Pick<ReturnType<typeof useMailbox>, 'get' | 'box' | 'edit'>
  web: Pick<ReturnType<typeof useWebmail>, 'drafts' | 'send' | 'sync' | 'discard' | 'report'>
  plans: Pick<ReturnType<typeof useAgenda>, 'change'>
  root: RefObject<HTMLElement | null>
  navigation: Pick<ReturnType<typeof useMailboxSession>,
    'session' | 'activeId' | 'draftTicket' | 'returnIndex' | 'setShowReply' | 'setSendError' | 'setSuggestion'>
  message?: Message
  rows: (Message | Draft)[]
  busy: boolean
  offline: boolean
  notice?: Notice
  navigate: (changes: Partial<Session>) => void
  connect: (account: Mailbox) => void
  setNotice: (value?: Notice) => void
  setDiscarding: (value: boolean) => void
}

export function draftActions({
  store, web, plans, navigation, root, message, rows, busy, offline, notice,
  navigate, connect, setNotice, setDiscarding,
}: DraftOptions) {
  const { box, edit } = store
  const { id, prefs } = box
  const { session, activeId, draftTicket, returnIndex, setShowReply, setSendError, setSuggestion } = navigation
  const { writing, view, query } = session

  function openDraft(item: Draft) {
    if (writing?.id === item.id) {
      // Editing the current row should return to the mounted editor and preserve its caret.
      const field = deliveryError(writing)?.field ?? (!writing.subject.trim() ? 'subject' : 'body')
      root.current?.querySelector<HTMLElement>(field === 'body' ? '.am-compose .am-body'
        : `.am-compose [name="${field}"]`)?.focus()
      return
    }
    if (item.envelopeOnly) {
      if (offline) return connect(box)
      const ticket = ++draftTicket.current
      void web.drafts.open(item).then(draft => {
        if (ticket === draftTicket.current && activeId.current === id)
          navigate({ selected: undefined, writing: draft, searching: !!query })
      }, error => {
        if (ticket === draftTicket.current && activeId.current === id) web.report(error)
      })
    } else navigate({ selected: undefined, writing: item, searching: !!query })
  }

  function startDraft(mode: Draft['mode'], address?: string) {
    if (busy) return
    const original = mode === 'new' ? undefined : message
    if (original?.loaded === false) return
    if (mode === 'forward' && original?.partial) return setNotice({ text: serverText(original.partial) })
    const existing = original && box.drafts.find((d) => d.mode === mode && d.originalId === original.id)
    const draft = existing ?? newDraft(box, mode, original)
    // Prefilled addresses and quoted text alone should not create a draft.
    navigate({ writing: address ? { ...draft, to: address } : draft })
    setNotice(undefined)
  }
  function changeDraft(draft: Draft) {
    const current = store.get(id) ?? box
    const next = web.drafts.stage(current, draft)
    navigate({ writing: next })
    edit(saveDraft(current, next), draft.files === writing?.files)
  }
  async function sendDraft(at?: number) {
    if (!writing || busy) return
    setSendError(undefined)
    if (offline) {
      setSendError(tr("邮箱连接已断开。重新连接后，请再次确认发送。"))
      connect(box)
      return
    }
    try {
      if (runtime.outbox && (at || prefs.undoSeconds)) {
        const job = await web.send(writing, at ? { at } : { delay: prefs.undoSeconds! })
        if (activeId.current !== id) return
        plans.change(job.id, job)
        navigate({ writing: undefined })
        if (job.status !== 'pending') setNotice({ text: tr("请核对投递记录"), agenda: 'jobs' })
        else if (job.warning) setNotice({ text: serverText(job.warning), job })
        else if (at) setNotice({ text: tr("已安排定时发送"), agenda: 'jobs' })
        else setNotice({ text: prefs.undoSeconds + " " + tr("秒后发送"), job })
        return
      }
      const result = await web.send(writing)
      void web.sync(false, true)
      navigate({ writing: undefined })
      setShowReply(!!(message && writing.threadId === message.threadId))
      setNotice({ text: result.rejected.length
        ? tr("部分收件人未接受，已为他们单独保留草稿")
        : serverText(result.warning || '') || tr("已提交给发件服务器") })
    } catch (error) {
      setSendError(errorText(error))
    }
  }
  async function discardDraft(draft: Draft) {
    if (busy) return
    if (notice?.resumeId === draft.id) setNotice(undefined)
    setDiscarding(true)
    draftTicket.current++
    const committed = await web.discard(draft).catch(error => { web.report(error); return false })
    setDiscarding(false)
    if (committed) {
      // A different draft may still be open on the right.
      if (writing?.id === draft.id) navigate({ writing: undefined })
      if (view === 'drafts') {
        setSuggestion(-1)
        const removed = rows.findIndex(row => row.id === draft.id)
        if (removed >= 0) returnIndex.current = removed
      }
      setNotice({ text: tr("草稿已丢弃") })
    }
  }

  return { openDraft, startDraft, changeDraft, sendDraft, discardDraft }
}
