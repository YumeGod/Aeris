import { useEffect, useRef, useState } from 'react'
import type { Mailbox } from './model'
import { forget, saveBox } from './persistence'

type State = 'saving' | 'saved' | 'failed'
const key = 'aeris-current-account'

export function useMailbox(initial: Mailbox[], onEmpty: () => void) {
  const [boxes, setBoxes] = useState(initial)
  // Async results always merge into the newest snapshot for their own
  // account, even if a draft was edited or the user switched accounts.
  const records = useRef(new Map(initial.map(box => [box.id, box])))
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
  const latest = useRef(new Map<string, Mailbox>())
  const pending = useRef(new Map<string, number>())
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
    records.current.set(next.id, next)
    setBoxes((all) => all.map((b) => (b.id === next.id ? next : b)))
  }
  // A late success must not clear a newer draft's save indicator.
  function flush(next: Mailbox) {
    cancelTimer(next.id)
    void saveBox(next, true).then(
      () => {
        if (latest.current.get(next.id) === next) {
          latest.current.delete(next.id)
          status(next.id, 'saved')
        }
      },
      (error) => {
        if (latest.current.get(next.id) === next) {
          setErrors(old => ({ ...old, [next.id]: error.message }))
          status(next.id, 'failed')
        }
      },
    )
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
    flushAll()
    await Promise.all([...latest.current.values()].map(box => saveBox(box)))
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
  }
  async function remove(account: string) {
    cancelTimer(account)
    await forget(account)
    latest.current.delete(account)
    records.current.delete(account)
    const next = boxes.find(b => b.id !== account)
    if (!next) {
      try { localStorage.removeItem(key) } catch { /* optional */ }
      onEmpty()
      return
    }
    setBoxes(all => all.filter(b => b.id !== account))
    choose(next.id)
  }
  useEffect(() => {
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
    flushAll()
    try {
      await saveBox(next)
      latest.current.delete(next.id)
      status(next.id, 'saved')
      replace(next)
      return true
    } catch {
      return false
    } finally {
      setBusy(false)
    }
  }
  return {
    box,
    boxes,
    settle,
    busy,
    select,
    edit,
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
