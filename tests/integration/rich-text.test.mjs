import test from 'node:test'
import assert from 'node:assert/strict'
import { simpleParser } from 'mailparser'
import { composeMime, readMime } from '../../server/mail/mime.mjs'
import { mergeDrafts } from '../../src/services/draftProtection.ts'
import {
  encodeLetter, hasSignature, imageMarkup, linkAddress, pictureMap, plainMarkup,
} from '../../src/features/composer/richText.ts'

// The serializer reads the editable DOM's nodes, not layout or innerText.
function node(name, children = [], attributes = {}) {
  const childNodes = children.map(n => typeof n === 'string' ? { nodeName: '#text', nodeValue: n, nodeType: 3 } : n)
  childNodes.forEach((child, i) => child.nextSibling = childNodes[i + 1] || null)
  return {
    nodeName: name.toUpperCase(), nodeType: 1, childNodes,
    getAttribute: key => attributes[key], style: attributes.style || {},
  }
}
const read = (...nodes) => encodeLetter(node('div', nodes), new Map())

test('普通草稿保持纯文本，编辑器末行的占位换行不进入正文', () => {
  assert.deepEqual(read(node('br')), { body: '', html: undefined })
  assert.deepEqual(read('开头', node('div', ['次行']), node('div', [node('br')])), {
    body: '开头\n次行\n', html: undefined,
  })
  assert.equal(read('开头', node('br'), node('br')).body, '开头\n')
  assert.equal(read(node('br'), node('br'), '落款').body, '\n\n落款')
  assert.equal(plainMarkup('<img>\n下一行\n'), '&lt;img&gt;<br>下一行<br><br>')
})

test('保留基本格式和纯文本备份，拒绝脚本、外链图片及任意样式', () => {
  const letter = read(
    node('p', [node('b', ['<一>']), node('i', ['段']), '文字']),
    node('ol', [node('li', ['甲']), node('li', [node('strike', ['乙'])])]),
    node('div', [
      node('span', ['尾注'], { style: { fontWeight: '700', backgroundImage: 'url(https://invalid.test)' } }),
      node('a', ['内文'], { href: 'javascript:alert(1)' }),
      node('img', [], { src: 'https://invalid.test/pixel' }),
      node('script', ['alert(1)']),
    ]),
  )
  assert.equal(letter.body, '<一>段文字\n甲\n乙\n尾注内文')
  assert.equal(letter.html, '<div><strong>&lt;一&gt;</strong><em>段</em>文字</div><ol><li>甲</li><li><s>乙</s></li></ol><div><strong>尾注</strong>内文</div>')
})

test('仅接受完整的 HTTP(S) 链接，丢弃凭据、控制字符和多余属性', () => {
  for (const url of ['javascript:void(0)', '//example.test', 'https://name:pass@example.test', 'mailto:user@example.test',
    'https://example.test\nfoo', 'https://example.test\\foo', 'file:///tmp/test', 'https://']) {
    assert.equal(linkAddress(url), undefined)
  }
  assert.equal(linkAddress(' https://example.test  '), 'https://example.test/')
  assert.equal(read(node('a', ['A & B'], { href: 'https://example.test/?a=1&b=2', onclick: 'x' })).html,
    '<a href="https://example.test/?a=1&amp;b=2">A &amp; B</a>')
})

test('插图只绑定当前附件，移除前面的附件自动重排 CID，旧的图片及 SVG 均不可注入', () => {
  const doc = new File(['1'], 'letter.txt', { type: 'text/plain' })
  const file = new File(['2'], 'A "B".png', { type: 'image/png' })
  const svg = new File(['3'], 'file.svg', { type: 'image/svg+xml' })
  const urls = new Map([[file, 'blob:local'], [svg, 'blob:svg']])
  const root = node('div', [
    node('img', [], { src: 'blob:local', alt: 'x' }),
    node('img', [], { src: 'data:image/png;base64,abc' }),
    node('img', [], { src: 'blob:svg' }),
  ])
  const before = encodeLetter(root, pictureMap([doc, file, svg], urls))
  assert.equal(before.body, '[A "B".png]')
  assert.equal(before.html, '<img src="cid:aeris-1@inline" alt="A &quot;B&quot;.png">')
  assert.equal(encodeLetter(root, pictureMap([file], urls)).html, imageMarkup({ src: 'cid:aeris-0@inline', name: file.name }))
  assert.equal(encodeLetter(root, pictureMap([svg], urls)).html, undefined)
  const restored = encodeLetter(node('div', [node('img', [], { src: 'cid:aeris-0@inline' })]), pictureMap([file], urls, true))
  assert.equal(restored.html, imageMarkup({ src: 'blob:local', name: file.name }))
})

test('多行签名只在独立段落完整匹配，支持回复引用和不同换行符', () => {
  const sign = 'Aeris\nLin'
  assert.equal(hasSignature('正文\n\nAeris\r\nLin\n\n> 原文', sign), true)
  assert.equal(hasSignature('\n\nAeris\nLin', sign), true)
  assert.equal(hasSignature('来自 Aeris\nLin', sign), false)
  assert.equal(hasSignature('> Aeris\n> Lin', sign), false)
})

const sender = { name: '小林', email: 'lin@example.test' }
const letter = { to: ['mei@example.test'], subject: '行程', body: '行程\n[map.png]' }

test('富文本发信在 MIME 中清理危险内容，只对有效附件生成 CID，接收时按实际附件顺序恢复', async () => {
  const files = [
    { name: 'draft.txt', type: 'text/plain', base64: Buffer.from('Notes').toString('base64') },
    { name: 'map.png', type: 'image/png', base64: 'iVBORw0KGgo=' },
    { name: 'map.svg', type: 'image/svg+xml', base64: Buffer.from('<svg/>').toString('base64') },
  ]
  const { raw } = await composeMime(sender, {
    ...letter, files,
    html: [
      '<div style="position:fixed" onmouseover="test()"><strong>行程</strong>',
      '<a href="https://example.test/?x=1&amp;y=2" target="_blank">详情</a></div>',
      '<script>bad()</script><iframe src="https://untrusted.test"></iframe>',
      '<a href="javascript:alert(1)">不可信链接</a>',
      '<a href="https://user:pass@untrusted.test/">含凭据</a>',
      '<img src="cid:aeris-1@inline" alt="路线" onerror="bad()">',
      '<img src="cid:aeris-0@inline"><img src="cid:aeris-2@inline"><img src="cid:aeris-3@inline">',
      '<img src="https://untrusted.test/pixel"><img src="data:image/png;base64,AAAA">',
    ].join(''),
  })
  const parsed = await simpleParser(raw, { skipImageLinks: true, keepCidLinks: true })
  assert.match(parsed.html, /<strong>行程<\/strong>/)
  assert.match(parsed.html, /href="https:\/\/example.test\/\?x=1&amp;y=2"/)
  assert.match(parsed.html, /src="cid:aeris-1@inline" alt="路线"/)
  assert.doesNotMatch(parsed.html, /aeris-[023]@|bad\(|untrusted|data:|script|iframe|style=|onerror|onmouseover|target=/i)
  assert.deepEqual(parsed.attachments.filter(f => f.cid).map(f => f.cid), ['aeris-1@inline'])
  const message = await readMime({ folder: 'sent' }, raw)
  assert.equal(message.body.trim(), letter.body)
  assert.equal(message.files.length, files.length)
  const index = message.files.findIndex(f => f.name === 'map.png')
  assert.equal(message.files[index].base64, files[1].base64)
  assert.ok(message.html.includes('data-file="' + index + '"'))
  assert.match(message.html, /data-link="https:\/\/example.test\/\?x=1&amp;y=2"/)
  assert.doesNotMatch(message.html, / src=| href=|cid:|data-remote/)
  assert.equal(message.hasRemoteImages, undefined)
})

test('纯文本草稿、超长或被完全过滤的 HTML 不生成空的替代正文', async () => {
  for (const html of [undefined, 'x'.repeat(1_000_001), '<script>bad()</script><img src="https://untrusted.test/">']) {
    const { raw } = await composeMime(sender, { ...letter, html })
    assert.doesNotMatch(raw.toString(), /Content-Type: text\/html/i)
    const message = await readMime({}, raw)
    assert.equal(message.html, undefined)
    assert.equal(message.body.trim(), letter.body)
  }
})

test('同一份草稿只更改排版也能保存、合并和识别冲突，正文相同不会覆盖格式', () => {
  const base = { id: 'draft', mode: 'new', date: 1, subject: '行程', to: 'mei@example.test', body: '行程', files: [] }
  const mine = { ...base, html: '<strong>行程</strong>' }
  const theirs = { ...base, html: '<u>行程</u>' }
  const conflict = mergeDrafts([base], [mine], [theirs])
  assert.equal(conflict.conflict, true)
  assert.equal(conflict.drafts.length, 2)
  assert.deepEqual(conflict.drafts.find(d => d.id === base.id), mine)
  assert.equal(conflict.drafts.find(d => d.id.startsWith('copy-')).html, theirs.html)
  assert.deepEqual(mergeDrafts([base], [mine], [base]).drafts, [mine])
  assert.deepEqual(mergeDrafts([base], [base], [theirs]).drafts, [theirs])
  assert.equal(mergeDrafts([base], [mine], [{ ...mine, date: 2 }]).conflict, false)
  assert.equal(mergeDrafts([mine], [base], [theirs], base.id).conflict, true)
})
