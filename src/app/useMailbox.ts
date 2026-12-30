import { t as tr } from '../locales/i18n.ts'
import { useEffect, useRef, useState } from 'react'
import type { Mailbox, Theme } from '../domain/model'
import { applyLoginTheme } from './loginTheme'
import { consumeSave, forget, needsRecovery, protectDrafts, saveBox } from '../services/persistence'
import { MailError } from '../services/remote'

type State = 'saving' | 'saved' | 'failed'
const key = 'aeris-current-account'

export function useMailbox(initial: Mailbox[], onEmpty: () => void, notify?: (text: string) => void, loginChoice?: Theme) {
  const [boxes, setBoxes] = useState(() => applyLoginTheme(initial, loginChoice))
  // Async results always merge into the newest snapshot for their own
  // account, even if a draft was edited or the user switched accounts.
  const records = useRef(new Map(boxes.map(box => [box.id, box])))
  const [id, setId] = useState(() => {
    try {
      return initial.find((b) => b.id === localStorage.getItem(key))?.id ?? initial[0].id
    } catch {
      return initial[0].id
    }
  })
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [states, setStates] = useState<Record<string, State>>({})
  const [expired, setExpired] = useState<Record<string, boolean>>({})
  const latest = useRef(new Map<string, Mailbox>())
  const pending = useRef(new Map<string, number>())
  const saving = useRef(new Map<string, { box: Mailbox; job: Promise<void> }>())
  const committing = useRef(new Set<string>())
  const box = boxes.find((b) => b.id === id)!

  function choose(next: string) {
    setId(next)
    try {
      localStorage.setItem(key, next)
    } catch {
      /* Selection is optional. */
    }
  }
  function status(account: string, state: State) {
    setStates((old) => (old[account] === state ? old : { ...old, [account]: state }))
  }
  function cancelTimer(account: string) {
    clearTimeout(pending.current.get(account))
    pending.current.delete(account)
  }
  function replace(next: Mailbox) {
    if (!records.current.has(next.id)) return
    records.current.set(next.id, next)
    setBoxes((all) => all.map((b) => (b.id === next.id ? next : b)))
  }
  function acknowledge(next: Mailbox, explicit = false) {
    latest.current.delete(next.id)
    const result = consumeSave(next, explicit ? next : records.current.get(next.id))
    if (result) {
      if (explicit || result.box !== next) replace(result.box)
      notify?.(result.notice)
    } else if (explicit) replace(next)
    status(next.id, 'saved')
  }
  function checkExpired(account: string, error: unknown) {
    if (error instanceof MailError && error.code === 'DISCONNECTED')
      setExpired(old => ({ ...old, [account]: true }))
  }
  // A late success must not clear a newer draft's save indicator.
  function flush(next: Mailbox) {
    cancelTimer(next.id)
    const prior = saving.current.get(next.id)
    if (prior?.box === next) return prior.job
    const job = saveBox(next, true)
    saving.current.set(next.id, { box: next, job })
    void job.then(
      () => {
        if (saving.current.get(next.id)?.box === next) saving.current.delete(next.id)
        if (latest.current.get(next.id) === next && !committing.current.has(next.id)) acknowledge(next)
      },
      (error) => {
        if (saving.current.get(next.id)?.box === next) saving.current.delete(next.id)
        if (latest.current.get(next.id) === next) {
          setErrors(old => ({ ...old, [next.id]: error.message }))
          status(next.id, 'failed')
          checkExpired(next.id, error)
        }
      },
    )
    return job
  }
  function edit(next: Mailbox, debounce = false) {
    if (!records.current.has(next.id)) return
    replace(next)
    status(next.id, 'saving')
    cancelTimer(next.id)
    latest.current.set(next.id, next)
    if (debounce)
      pending.current.set(
        next.id,
        window.setTimeout(() => flush(next), 160),
      )
    else flush(next)
  }
  function flushAll() {
    for (const account of pending.current.keys()) flush(latest.current.get(account)!)
  }
  async function settle() {
    await Promise.all([...latest.current.values()].map(flush))
  }
  function protect() {
    const protectedEdits = protectDrafts(latest.current.values())
    for (const account of pending.current.keys()) cancelTimer(account)
    latest.current.clear()
    records.current.clear()
    return protectedEdits
  }
  function select(next: string) {
    if (!busy) {
      flushAll()
      choose(next)
    }
  }
  async function install(next: Mailbox) {
    flushAll()
    records.current.set(next.id, next)
    setBoxes(all => [next, ...all.filter(b => b.id !== next.id)])
    choose(next.id)
    setExpired(old => ({ ...old, [next.id]: false }))
    if (needsRecovery(next)) edit(next)
  }
  async function remove(account: string) {
    cancelTimer(account)
    await forget(account)
    latest.current.delete(account)
    records.current.delete(account)
    const next = id !== account ? box : boxes.find(b => b.id !== account)
    if (!next) {
      try { localStorage.removeItem(key) } catch { /* optional */ }
      onEmpty()
      return
    }
    setBoxes(all => all.filter(b => b.id !== account))
    choose(next.id)
  }
  useEffect(() => {
    // Save a login choice and any recovered drafts together, once.
    boxes.forEach((account, i) => {
      if (account !== initial[i] || needsRecovery(account)) edit(account)
    })
    function check() {
      if (document.hidden) flushAll()
    }
    function warn(e: BeforeUnloadEvent) {
      if (latest.current.size) {
        flushAll()
        e.preventDefault()
        e.returnValue = true
      }
    }
    window.addEventListener('beforeunload', warn)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('pagehide', flushAll)
    return () => {
      window.removeEventListener('beforeunload', warn)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('pagehide', flushAll)
      flushAll()
    }
  }, [])

  // Do not dismiss the discarded draft until its deletion commits.
  async function commit(next: Mailbox) {
    if (busy) return false
    setBusy(true)
    committing.current.add(next.id)
    cancelTimer(next.id)
    try {
      await saveBox(next)
      acknowledge(next, true)
      return true
    } catch (error) {
      checkExpired(next.id, error)
      const current = latest.current.get(next.id)
      if (current) flush(current)
      notify?.(error instanceof MailError ? error.message : tr("操作失败，草稿已保留，请重试。"))
      return false
    } finally {
      committing.current.delete(next.id)
      setBusy(false)
    }
  }
  return {
    box,
    boxes,
    settle,
    protectDrafts: protect,
    expired: !!expired[id],
    busy,
    select,
    edit,
    replace,
    commit,
    get: (account: string) => records.current.get(account),
    install,
    remove,
    state: states[id] ?? 'saved',
    retry: () => edit(box),
    states,
    error: errors[id],
  }
}
