import { randomBytes, randomInt, randomUUID } from 'node:crypto'
import MailComposer from 'nodemailer/lib/mail-composer'
import { groupedRecipients } from '../server/mail/delivery.mjs'
import { outgoingHtml, prepareHtml } from '../server/mail/html.mjs'
import { checkSize, MailError } from '../server/mail/mime.mjs'
import { searchPage, searchScope } from '../server/mail/search.mjs'
import { folderId, folderIndex, manageFolders, syncFolders, systemFolders } from '../server/mail/folders.mjs'

const sampleFolder = '潮汐计划'

function attachment(name, type, text) {
  return { name, type, base64: Buffer.from(text, 'utf8').toString('base64') }
}

function seed(add, custom) {
  const now = Date.now()
  const ago = (minutes) => now - minutes * 60_000
  const lin = 'lin.qiao@yumegod.com'
  const xu = 'xu@yumegod.com'
  const ann = 'ann@yumegod.com'

  add({
    folder: custom,
    date: ago(12860),
    from: '许知行',
    email: xu,
    subject: '春潮录音 · 设备清单',
    body: '码头的环境声交给我。\n\n带两支指向麦、一套防风罩，记得把海堤上的试录也留一份。',
  })
  add({
    folder: 'junk',
    date: ago(11300),
    from: '每周优惠',
    email: 'offers@catalog.example.test',
    subject: '限时折扣提醒',
    body: '精选商品限时优惠。此信是本地模拟中的垃圾邮件样本。',
    unread: true,
  })

  add({
    folder: 'archive',
    date: ago(10312),
    from: '北岸书店',
    email: 'books@yumegod.com',
    subject: '《潮汐来信》首场分享会',
    body: '二楼的小厅给你们留好了，能坐三十人。靠窗那排椅子可以收起来，正好放两张桌子展书。\n\n到店后直接找小满，音箱和投影线都在她那儿。',
  })
  add({
    folder: 'archive',
    date: ago(7260),
    from: '裴远',
    email: 'pei@yumegod.com',
    subject: '渡口录音的使用许可',
    body: '老陈回电话了，可以用那段收缆的声音。他说不用写全名，片尾留一句「谢谢渡口的陈师傅」就好。\n\n书里如果也用到他的照片，记得先给他看看。',
  })
  const headphones = add({
    folder: 'sent',
    date: ago(4426),
    to: xu,
    subject: '展厅入口的试听机',
    body: '阿许，能借两副封闭式耳机吗？入口挨着咖啡吧，开放式的容易听到磨豆机。\n\n我周四顺路去棚里取，顺便把上次借的录音笔还给你。',
  })
  add({
    date: ago(4140),
    from: '许知行',
    email: xu,
    subject: '回复：展厅入口的试听机',
    body: '给你留了两副，转接头也一起装进灰色收纳包了。周四我不在，报我的名字找前台拿就行。',
    threadId: headphones,
  })
  add({
    date: ago(2888),
    from: '周予安',
    email: ann,
    starred: true,
    subject: '片尾名单，麻烦核对两处署名',
    body: '录音那栏已经改成「许知行」。还有两处想请你确认一下。\n\n陈师傅的致谢是不是放在最后一帧？北岸书店那边希望用店名，还是用主理人的名字？\n\n我周五上午出最后一版字幕。',
  })
  add({
    date: ago(1825),
    from: '沈屿',
    email: 'yu.shen@yumegod.com',
    subject: '周末去旧码头补拍吗？',
    body: '我昨天路过，发现红色雨棚已经拆了。现在从桥上望过去，正好能拍到两班渡船交错的瞬间。\n\n你要是也去，我们六点半在南门碰头。长焦我带。',
  })
  add({
    date: ago(1318),
    from: '小满',
    email: 'xiaoman@yumegod.com',
    subject: '书店这边还剩四个座位',
    body: '目前报名二十六人，其中有两位想带孩子来。我把第一排靠过道的位子留给他们了。\n\n如果工作室还有朋友要来，今晚告诉我一声，我先把报名入口关掉。',
  })
  add({
    date: ago(347),
    from: '陈悦',
    email: 'yue@yumegod.com',
    subject: '第一批样书到了',
    html: `<h2>《潮汐来信》</h2>
      <p>白封面和蓝封面各收到三本，放在你桌上了。蓝色那本晒过太阳后颜色会浅一点，建议带去书店，在窗边再看一次。</p>
      <img style="border-radius:12px" src="https://images.example.test/covers.jpg" alt="两款封面在自然光下的对比">
      <p>印厂等我们<strong>明天下午</strong>回话。你下午有空吗？</p>
      <p><a href="https://studio.example.test/tide/proofs">查看校样记录</a></p>`,
    body: '白封面和蓝封面各收到三本，放在你桌上了。蓝色那本晒过太阳后颜色会浅一点，建议带去书店，在窗边再看一次。\n\n印厂等我们明天下午回话。',
  })
  const opening = add({
    folder: 'sent',
    date: ago(212),
    to: lin,
    subject: '开场的那段独白',
    body: '林乔，我剪了一版只留环境声的开头。你听听，第一句话晚一点进，能不能让人先听出来是在船上？\n\n要是顺耳，我就按这个节奏调整后面的采访。',
  })
  add({
    date: ago(134),
    from: '叶宁',
    email: 'ning@yumegod.com',
    unread: true,
    subject: '分享会当天的分工表',
    body: '把试音提前了半小时，这样开门前还能完整走一遍。附件是刚和书店对过的时间表。\n\n散场后我留下来收书。谁方便把两副耳机带回工作室？',
    files: [
      attachment(
        '北岸书店 · 现场分工.csv',
        'text/csv',
        '\uFEFF时间,事项,负责人,地点\r\n13:00,设备试音,许知行,二楼小厅\r\n13:30,全流程彩排,林乔,二楼小厅\r\n14:00,签到入场,小满,一楼入口\r\n14:30,对谈与试听,林乔,二楼小厅\r\n16:00,签书与撤场,叶宁,窗边长桌\r\n',
      ),
    ],
  })
  add({
    date: ago(39),
    from: '方澄',
    email: 'cheng@yumegod.com',
    unread: true,
    subject: '留一张跨页给海面吧',
    body: '试着把第 32 页的文字拿掉，翻过去的那一瞬间，海面刚好和下一页的天空接上了。\n\n旁白可以挪到前一页的照片下面。你下午有空吗？我把两版摊开，我们一起看。',
  })
  add({
    date: ago(6),
    from: '林乔',
    email: lin,
    cc: xu + ', ' + ann,
    unread: true,
    starred: true,
    threadId: opening,
    subject: '《潮汐来信》开场的三十秒',
    body: '我把两个版本来回听了几遍，还是喜欢先听到船笛的那一版。\n\n前八秒就让海风和脚步声留着。等船离岸，再放陈师傅那句「我在这儿等了四十年船」。听见他说话的时候，画面刚好切到空下来的长椅。\n\n我把几个剪辑点记在附件里了。你听听最后那一处，呼吸声要不要也留下来？\n\n林乔',
    files: [
      attachment(
        '开场试听笔记.txt',
        'text/plain',
        '《潮汐来信》开场试听笔记\n\n00:00　保留码头的脚步声，不铺音乐。\n00:04　船笛轻一点，别盖住海风。\n00:08　船离岸，接陈师傅的第一句采访。\n00:16　切到长椅，停两秒再出片名。\n00:27　下一句之前的呼吸声，留或剪，现场再听一次。\n',
      ),
    ],
  })
}

// Like IMAP APPEND, each edit gets a new UID. The transport survives a
// disconnect, but is isolated from both the account vault and real mail.
function previewDrafts(validity) {
  const scope = randomBytes(12).toString('hex')
  const prefix = 'd:' + scope + ':' + validity + ':'
  let uid = 0
  const drafts = new Map()
  function find(remoteId) {
    if (!drafts.has(remoteId)) throw Object.assign(new MailError('DRAFT_STALE', '草稿已在其他设备更改。'), { status: 409 })
    return drafts.get(remoteId)
  }
  return {
    async listDrafts() {
      const rows = [...drafts.values()].reverse().slice(0, 500).map(({ files, body, html, ...row }) =>
        ({ ...row, hasFiles: !!files.length, size: Buffer.byteLength(body) + files.reduce((n, f) => n + Buffer.byteLength(f.base64, 'base64'), 0) }))
      return { supported: true, scope, drafts: rows, truncated: drafts.size > rows.length }
    },
    async readDraft(remoteId) { return { draft: structuredClone(find(remoteId)) } },
    async checkDraft(remoteId) { find(remoteId); return { current: true } },
    async saveDraft(draft, previous) {
      if (previous) find(previous)
      const remoteId = prefix + (++uid)
      drafts.set(remoteId, { ...structuredClone(draft), remoteId })
      if (previous) drafts.delete(previous)
      return { remoteId, scope }
    },
    async deleteDraft(remoteId) {
      find(remoteId)
      drafts.delete(remoteId)
      return { deleted: true }
    },
  }
}

function mailbox(owner, validity) {
  const messages = new Map()
  let uid = 0
  let inboxNext = 1
  const inboxStatus = () => ({ inboxCursor: validity + ':' + inboxNext })
  const nextId = (folder) => {
    uid++
    if (folder === 'inbox') inboxNext = uid + 1
    return folder + ':' + validity + ':' + uid
  }

  function add({
    folder = 'inbox',
    date,
    from = owner.name,
    email = owner.email,
    to = owner.email,
    cc,
    bcc,
    subject,
    body,
    html,
    files = [],
    unread = false,
    starred = false,
    internetId = '<' + randomUUID() + '@yumegod.com>',
    threadId,
    references = threadId ? [threadId] : [],
  }) {
    const id = nextId(folder)
    messages.set(id, {
      id,
      internetId,
      threadId: threadId || internetId,
      ...(references.length && { references }),
      folder,
      date,
      from,
      email,
      to,
      cc,
      ...(bcc && { bcc }),
      subject,
      body,
      ...(html && { html }),
      avatar: email === owner.email ? -1 : 5,
      unread,
      starred,
      tags: [],
      files,
      hasFiles: !!files.length,
      loaded: true,
    })
    return internetId
  }
  // Keep folder names on the simulated transport as on IMAP. The API and
  // preview share all validation, hierarchy and empty-folder checks.
  const paths = new Set([sampleFolder])
  const directory = {
    async list() {
      return [...paths].map(path => ({ path, name: path, delimiter: '/', flags: new Set() }))
    },
    async mailboxCreate(path) {
      paths.add(path)
      return { path, created: true }
    },
    async status(path) {
      const folder = folderId(owner.email, path)
      return { messages: [...messages.values()].filter(item => item.folder === folder).length }
    },
    async mailboxDelete(path) {
      paths.delete(path)
      return { path }
    },
    async mailboxRename(path, newPath) {
      paths.delete(path)
      paths.add(newPath)
      const before = folderId(owner.email, path), after = folderId(owner.email, newPath)
      for (const item of [...messages.values()]) {
        if (item.folder !== before) continue
        messages.delete(item.id)
        item.folder = after
        item.id = after + item.id.slice(before.length)
        messages.set(item.id, item)
      }
      return { path, newPath }
    },
  }
  seed(add, folderId(owner.email, sampleFolder))
  return { messages, add, nextId, directory, inboxStatus, validity, drafts: previewDrafts(validity) }
}

// Each preview process owns its own mail. A closed connection releases only
// that handle. There is no transport, recipient delivery or disk persistence.
export function createPreviewMail(findMailbox) {
  const accounts = new Map()
  let validity = randomInt(1, 0x7fffffff)
  return async function connect({ email, name }) {
    const key = email.trim().toLowerCase()
    if (!accounts.has(key)) accounts.set(key, mailbox({ email: key, name }, validity++))
    const { messages, add, nextId, directory, inboxStatus, validity: generation, drafts } = accounts.get(key)
    const index = () => folderIndex(directory, key)
    let closed = false
    function active() {
      if (closed) throw new MailError('DISCONNECTED', '邮箱已断开，请重新连接。')
    }
    function message(id) {
      active()
      const item = messages.get(id)
      if (!item) throw new MailError('STALE', '这封邮件已变动，请同步邮箱后重试。')
      return item
    }
    function visible(item) {
      const { bcc, ...fields } = item
      return bcc && item.folder === 'sent' && item.email === key ? { ...fields, bcc } : fields
    }
    function summary(item) {
      const { html, ...fields } = visible(item)
      return {
        ...fields, body: item.body.replace(/\s+/g, ' ').trim().slice(0, 220),
        tags: [], files: [], loaded: false,
      }
    }
    return {
      setName(value) { name = value },
      async quota() {
        active()
        // Read the simulated domain directory on every refresh. An admin can
        // change a mailbox's allocation while its owner is still signed in.
        const row = findMailbox?.(key)
        if (!row) return { usedBytes: 1344 * 1024 ** 2, limitBytes: 5 * 1024 ** 3 }
        if (!row.quotaMiB) return { unavailable: true }
        return { usedBytes: row.usedBytes, limitBytes: row.quotaMiB * 1024 ** 2 }
      },
      ...Object.fromEntries(Object.entries(drafts).map(([op, command]) => [op, async (...args) => {
        active()
        return command(...args)
      }])),
      async folders(action, id, name) {
        active()
        return manageFolders(directory, await index(), key, action, id, name)
      },
      async search(query, trash, cursor, cancelled, filter) {
        active()
        const scope = searchScope(query, trash, cursor, filter, [...(await index()).entries.keys()])
        const next = scope.next
        const rows = []
        for (const folder of scope.folders) {
          if (cancelled?.()) break
          const hits = new Map()
          for (const item of messages.values()) {
            if (item.folder !== folder) continue
            const fields = [item.from, item.email, item.to, item.cc, visible(item).bcc, item.subject, item.body, ...item.files.map(f => f.name)]
            const text = fields.join(' ').toLowerCase()
            if (scope.terms.every(term => text.includes(term))) hits.set(Number(item.id.split(':')[2]), item)
          }
          for (const uid of searchPage([...hits.keys()], folder, cursor, next)) rows.push(summary(hits.get(uid)))
        }
        return { messages: rows.sort((a, b) => b.date - a.date), cursor: Object.keys(next).length ? next : undefined }
      },
      async inboxStatus() {
        active()
        return inboxStatus()
      },
      async sync(limit, focus, before) {
        active()
        if (!Number.isInteger(limit) || limit < 1 || limit > 500)
          throw new MailError('LIMIT', '同步数量无效。')
        // IMAP fetches the newest UIDs per folder and then sorts by message date.
        const current = await index()
        const { chosen, skipped } = syncFolders(current, focus)
        const selected = before ? Object.keys(before) : [...Object.keys(systemFolders), ...chosen]
        const fetched = new Map(), history = {}, unreadCounts = {}, generations = {}
        for (const folder of selected) {
          if (before && ((!Object.hasOwn(systemFolders, folder) && !current.entries.has(folder)) ||
              !String(before[folder]).startsWith(folder + ':' + generation + ':')))
            throw Object.assign(new MailError('HISTORY_STALE', '邮件夹已更新，请重新同步。'), { status: 409 })
          generations[folder] = String(generation)
          unreadCounts[folder] = 0
        }
        const rows = []
        for (const item of [...messages.values()].reverse()) {
          if (!Object.hasOwn(generations, item.folder)) continue
          if (item.unread) unreadCounts[item.folder]++
          if (before && Number(item.id.split(':')[2]) >= Number(before[item.folder].split(':')[2])) continue
          const page = fetched.get(item.folder) ?? []
          if (page.length === limit) { history[item.folder] = page.at(-1); continue }
          page.push(item.id)
          fetched.set(item.folder, page)
          rows.push(summary(item))
        }
        const page = { messages: rows.sort((a, b) => b.date - a.date), hasMore: !!Object.keys(history).length,
          history, generations, unreadCounts }
        if (before) return page
        return { ...page, ...inboxStatus(), folders: current.folders,
          ...(skipped.length && { skippedFolders: skipped }) }
      },
      async read(id) {
        const { html, ...item } = visible(message(id))
        if (html) Object.assign(item, prepareHtml(html, outgoingHtml(html, item.files).parts))
        return structuredClone(item)
      },
      async source(id) {
        // Preview mail has no IMAP octets. Use stable MIME boundaries so the
        // exported sample is identical after reconnecting to this mailbox.
        const item = visible(message(id))
        const { parts } = outgoingHtml(item.html, item.files)
        const node = new MailComposer({
          disableFileAccess: true,
          disableUrlAccess: true,
          messageId: item.internetId,
          baseBoundary: item.internetId.slice(1, 37),
          date: new Date(item.date),
          from: { name: item.from, address: item.email },
          to: item.to, cc: item.cc, bcc: item.bcc,
          subject: item.subject, text: item.body, html: item.html,
          inReplyTo: item.references?.at(-1),
          references: item.references,
          attachments: item.files.map((file, i) => ({
            filename: file.name, contentType: file.type, content: Buffer.from(file.base64, 'base64'),
            cid: parts?.[i].cid,
          })),
        }).compile()
        node.keepBcc = !!item.bcc
        const raw = await node.build()
        checkSize(raw.length)
        return { base64: raw.toString('base64') }
      },
      async mutate(id, patch) {
        const item = message(id)
        if (Object.hasOwn(patch, 'purge')) {
          if (patch.purge !== true || Object.keys(patch).length !== 1 || item.folder !== 'trash')
            throw new MailError('STALE', '只能永久删除回收站中的邮件。')
          messages.delete(id)
          return { id: null, purged: true }
        }
        if (patch.folder !== undefined && !Object.hasOwn(systemFolders, patch.folder) && !(await index()).entries.has(patch.folder))
          throw new MailError('FOLDER', '无效的邮件夹。')
        if (typeof patch.unread === 'boolean') item.unread = patch.unread
        if (typeof patch.starred === 'boolean') item.starred = patch.starred
        if (patch.folder && item.folder !== patch.folder) {
          messages.delete(id)
          item.folder = patch.folder
          item.id = nextId(item.folder)
          messages.set(item.id, item)
        }
        return { id: item.id }
      },
      async send(draft) {
        active()
        const recipients = groupedRecipients(draft)
        if (!recipients) throw new MailError('INVALID_DRAFT', '请检查收件人和邮件内容。')
        const { to, cc = [], bcc = [] } = recipients
        const { subject, body, files = [], inReplyTo } = draft
        const parent = inReplyTo && [...messages.values()].find((item) => item.internetId === inReplyTo)
        const { html } = outgoingHtml(draft.html, files)
        const copy = {
          html,
          date: Date.now(),
          from: name,
          email: key,
          to: to.join(', '),
          cc: cc.join(', ') || undefined,
          subject,
          body,
          threadId: parent?.threadId || inReplyTo,
          references: inReplyTo ? [...(parent?.references ?? []), inReplyTo].slice(-32) : [],
          files: files.map(({ name, type, base64 }) => ({ name, type, base64 })),
        }
        const internetId = add({ ...copy, folder: 'sent', bcc: bcc.join(', ') || undefined })
        if ([...to, ...cc, ...bcc].some(address => address.toLowerCase() === key))
          add({ ...copy, internetId, folder: 'inbox', unread: true })
        return { internetId, rejected: [], warning: '预览邮件已存入「已发送」，未实际投递。' }
      },
      async close() {
        closed = true
      },
    }
  }
}
