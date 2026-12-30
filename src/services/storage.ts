import { t as tr } from '../locales/i18n.ts'
import { restorePreferences, type Mailbox } from '../domain/model.ts'

const STORE = 'mailboxes'
let tail: Promise<void> = Promise.resolve()

// Reads share the write queue. A failed write is reported to its own
// caller, but must not prevent the user from retrying after removing a file.
function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const result = tail.then(operation)
  tail = result.then(
    () => {},
    () => {},
  )
  return result
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('aeris-mail', 1)
    let blocked = false
    request.onblocked = () => {
      blocked = true
      reject(new Error(tr("请关闭其他 Aeris 页面后重试。")))
    }
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: 'id' })
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      if (blocked) request.result.close()
      else resolve(request.result)
    }
  })
}

async function transact(mode: IDBTransactionMode, run: (store: IDBObjectStore) => void) {
  const db = await openDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      // A successful put() can still be rolled back, e.g. on a quota error.
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error ?? new Error(tr("本地保存已中止。")))
      try {
        run(tx.objectStore(STORE))
      } catch (error) {
        // Synchronous errors such as DataCloneError also abort the transaction.
        tx.abort()
        reject(error)
      }
    })
  } finally {
    db.close()
  }
}

export async function loadAll(): Promise<Mailbox[]> {
  return enqueue(async () => {
    let boxes: Mailbox[] = []
    await transact('readonly', (store) => {
      const request = store.getAll()
      request.onsuccess = () => {
        boxes = request.result
      }
    })
    // Leave prototype accounts and any drafts created in them untouched.
    return boxes.filter((box) => box.remote).map((box) => ({ ...box, prefs: restorePreferences(box.prefs) }))
  })
}

export async function saveBox(box: Mailbox): Promise<void> {
  const snapshot = structuredClone(box)
  return enqueue(() =>
    transact('readwrite', (store) => {
      store.put(snapshot)
    }),
  )
}

export async function removeAccount(id: string) {
  if (!id.startsWith('mail-')) throw new Error(tr("只能移除自行添加的账户。"))
  await enqueue(() => transact('readwrite', store => { store.delete(id) }))
}
