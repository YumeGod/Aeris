import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { defaultPreferences } from '../../src/domain/model.ts'
import { loadAll, removeAccount, saveBox } from '../../src/services/storage.ts'

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
})

const pdfBytes = Buffer.from('%PDF-1.4\n%%EOF')
const photoBytes = Buffer.from([255, 216, 0, 1, 255, 217])

function mailbox(key = 'a') {
  const email = key + '@example.test'
  const remote = {
    email,
    name: key,
    imapHost: 'imap.example.test',
    imapPort: 993,
    smtpHost: 'smtp.example.test',
    smtpPort: 465,
  }
  return {
    id: 'mail-' + key.repeat(32),
    label: key,
    name: key,
    email,
    remote,
    prefs: { ...defaultPreferences },
    tags: [],
    drafts: [{ id: 'draft-1', mode: 'new', to: '', subject: '', body: key + ' 的草稿', date: 1, files: [] }],
    messages: [
      {
        id: 'inbox:25:1',
        threadId: 'thread',
        folder: 'inbox',
        from: '安',
        email: 'an@example.test',
        to: email,
        subject: '行程',
        body: '正文',
        date: 2,
        avatar: 5,
        starred: false,
        unread: true,
        tags: [],
        loaded: true,
        files: [new File([pdfBytes], '周末行程.pdf', { type: 'application/pdf' })],
      },
    ],
  }
}

// Inspect or populate the previous schema directly, independently of loadAll's filter.
function storedRows(rows = []) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('aeris-mail', 1)
    open.onerror = () => reject(open.error)
    open.onupgradeneeded = () => open.result.createObjectStore('mailboxes', { keyPath: 'id' })
    open.onsuccess = () => {
      const db = open.result
      const tx = db.transaction('mailboxes', rows.length ? 'readwrite' : 'readonly')
      const store = tx.objectStore('mailboxes')
      for (const row of rows) store.add(row)
      const all = store.getAll()
      tx.oncomplete = () => resolve(all.result)
      tx.onabort = () => reject(tx.error)
      db.close()
    }
  })
}

function abortAfterSuccess(t, method) {
  const original = IDBObjectStore.prototype[method]
  t.mock.method(
    IDBObjectStore.prototype,
    method,
    function (...args) {
      const request = original.apply(this, args)
      request.addEventListener('success', () => this.transaction.abort())
      return request
    },
    { times: 1 },
  )
}

test('两个页面首次打开都返回空列表，不写入账户', async () => {
  const peer = await import('../../src/services/storage.ts?second-tab')
  assert.deepEqual(await Promise.all([loadAll(), peer.loadAll()]), [[], []])
  assert.deepEqual(await storedRows(), [])
})

test('读取旧版玻璃设置时保留壁纸和原始记录，保存后不再重复换算', async () => {
  const box = mailbox()
  const wallpaper = new File([photoBytes], '云.jpg', { type: 'image/jpeg' })
  const { glassVersion, waveStrength, highlightStrength, ...legacy } = box.prefs
  box.prefs = { ...legacy, transparency: 89, blur: 13, wallpaper, background: 'wallpaper' }
  await storedRows([box])
  const [restored] = await loadAll()
  assert.equal(restored.prefs.transparency, 71.2)
  assert.equal(restored.prefs.blur, 30.4)
  assert.equal(restored.prefs.waveStrength, waveStrength)
  assert.equal((await storedRows())[0].prefs.glassVersion, undefined)
  await saveBox({ ...restored, prefs: { ...restored.prefs, waveStrength: 0 } })
  const [saved] = await loadAll()
  assert.equal(saved.prefs.glassVersion, glassVersion)
  assert.equal(saved.prefs.transparency, 71.2)
  assert.equal(saved.prefs.blur, 30.4)
  assert.equal(saved.prefs.highlightStrength, highlightStrength)
  assert.equal(saved.prefs.waveStrength, 0)
  assert.deepEqual(Buffer.from(await saved.prefs.wallpaper.arrayBuffer()), photoBytes)
})

test('旧版示例账户不再显示，原始草稿在读取、保存和移除真实账户后仍存在', async () => {
  const legacy = ['personal', 'work', 'school'].map((id) => ({
    id,
    drafts: [{ id: 'draft-' + id, body: '保留 ' + id + ' 的文字' }],
  }))
  await storedRows(legacy)
  assert.deepEqual(await loadAll(), [])
  const box = mailbox()
  await saveBox(box)
  assert.deepEqual(
    (await loadAll()).map((b) => b.id),
    [box.id],
  )
  for (const row of legacy) await assert.rejects(removeAccount(row.id))
  await removeAccount(box.id)
  assert.deepEqual(await loadAll(), [])
  const retained = await storedRows()
  assert.equal(retained.length, legacy.length)
  for (const row of legacy)
    assert.deepEqual(
      retained.find((b) => b.id === row.id),
      row,
    )
})

test('旧版真实账户无需认证类型即可加载，保留草稿和同步记录', async () => {
  const old = mailbox()
  old.lastSync = 1733100000000
  old.syncLimit = 150
  await storedRows([old])
  const [box] = await loadAll()
  assert.deepEqual(box.remote, old.remote)
  assert.equal(box.lastSync, old.lastSync)
  assert.equal(box.syncLimit, old.syncLimit)
  assert.deepEqual(box.drafts, old.drafts)
  assert.equal(box.messages[0].files[0].name, '周末行程.pdf')
})

test('OAuth 邮箱无需密码即可保存，重新打开时仍能区分授权服务商', async () => {
  const google = mailbox()
  const microsoft = mailbox('b')
  google.remote.provider = 'google'
  microsoft.remote.provider = 'microsoft'
  await Promise.all([saveBox(google), saveBox(microsoft)])
  const stored = await storedRows()
  assert.doesNotMatch(JSON.stringify(stored), /"(?:password|accessToken|refreshToken)"/)
  const refreshed = await import('../../src/services/storage.ts?oauth')
  const boxes = await refreshed.loadAll()
  assert.deepEqual(boxes.map((box) => box.remote), [google.remote, microsoft.remote])
})

test('草稿附件、壁纸与邮件状态保存在所属账户，刷新后文件内容完整', async () => {
  const box = mailbox()
  const work = mailbox('b')
  const pdf = box.messages[0].files[0]
  box.prefs.wallpaper = new File([photoBytes], '我的壁纸.jpg', { type: 'image/jpeg' })
  box.prefs.background = 'wallpaper'
  box.drafts[0].files = [pdf, box.prefs.wallpaper]
  box.messages[0].starred = true
  await Promise.all([saveBox(work), saveBox(box)])
  const refreshed = await import('../../src/services/storage.ts?refresh')
  const [saved, other] = await refreshed.loadAll()
  assert.equal(saved.messages[0].starred, true)
  assert.equal(saved.prefs.background, 'wallpaper')
  const [route, photo] = saved.drafts[0].files
  assert.equal(route.name, '周末行程.pdf')
  assert.equal(route.type, 'application/pdf')
  assert.deepEqual(Buffer.from(await route.arrayBuffer()), pdfBytes)
  assert.equal(photo.name, '我的壁纸.jpg')
  assert.deepEqual(Buffer.from(await photo.arrayBuffer()), photoBytes)
  assert.deepEqual(Buffer.from(await saved.prefs.wallpaper.arrayBuffer()), photoBytes)
  saved.prefs.background = 'aurora'
  await refreshed.saveBox(saved)
  const [water, secondAccount] = await loadAll()
  assert.equal(water.prefs.background, 'aurora')
  assert.deepEqual(Buffer.from(await water.prefs.wallpaper.arrayBuffer()), photoBytes)
  assert.deepEqual(secondAccount.prefs, work.prefs)
  assert.deepEqual(other.drafts, work.drafts)
  assert.deepEqual(other.prefs, work.prefs)
})

test('快速连续修改时按调用顺序保存快照，后续编辑不会串入前一次写入', async () => {
  const box = mailbox()
  box.drafts[0].body = '第一版'
  const first = saveBox(box)
  const between = loadAll()
  box.drafts[0].body = '第二版'
  const second = saveBox(box)
  box.drafts[0].body = '尚未保存的输入'
  const [, snapshot] = await Promise.all([first, between, second])
  assert.equal(snapshot[0].drafts[0].body, '第一版')
  assert.equal((await loadAll())[0].drafts[0].body, '第二版')
})

test('单次写入成功后事务仍可能中止，失败保留旧草稿并允许重试', async (t) => {
  const box = mailbox()
  await saveBox(box)
  const previous = box.drafts[0].body
  box.drafts[0].body = '新版本'
  box.drafts[0].files = [box.messages[0].files[0]]
  abortAfterSuccess(t, 'put')
  await assert.rejects(saveBox(box))
  const [unchanged] = await loadAll()
  assert.equal(unchanged.drafts[0].body, previous)
  assert.equal(unchanged.drafts[0].files.length, 0)
  await saveBox(box)
  const [retried] = await loadAll()
  assert.equal(retried.drafts[0].body, '新版本')
  assert.equal(retried.drafts[0].files[0].name, '周末行程.pdf')
})

test('读取失败时向调用方报错，不把故障当作空数据库', async (t) => {
  const box = mailbox()
  box.drafts[0].body = '需要保留的文字'
  await saveBox(box)
  t.mock.method(
    IDBObjectStore.prototype,
    'getAll',
    () => {
      throw new Error('模拟读取失败')
    },
    { times: 1 },
  )
  await assert.rejects(loadAll(), /模拟读取失败/)
  assert.equal((await loadAll())[0].drafts[0].body, '需要保留的文字')
})

test('删除事务中止后账户仍在，重试删除最后一个账户并刷新后仍为空', async (t) => {
  const box = mailbox()
  await saveBox(box)
  abortAfterSuccess(t, 'delete')
  await assert.rejects(removeAccount(box.id))
  assert.deepEqual((await loadAll())[0].drafts, box.drafts)
  const [, empty] = await Promise.all([removeAccount(box.id), loadAll()])
  assert.deepEqual(empty, [])
  const refreshed = await import('../../src/services/storage.ts?empty')
  assert.deepEqual(await refreshed.loadAll(), [])
  assert.deepEqual(await storedRows(), [])
})
