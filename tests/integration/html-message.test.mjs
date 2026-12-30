import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { prepareHtml } from '../../server/mail/html.mjs'
import { readMime, summary } from '../../server/mail/mime.mjs'
import { serveApp } from '../../server/start.mjs'
import { imageSource, linkAction, readerSource } from '../../src/features/reader/messageFrame.ts'

test('formatted mail preserves text, simple styles, tables and inert links without active content', () => {
  const { html, hasRemoteImages } = prepareHtml([
    '<head><base href="https://unsafe.test/"><meta http-equiv="refresh" content="0;url=https://unsafe.test/"></head>',
    '<style>@import url(https://unsafe.test/s.css)</style><script>script marker</script>',
    '<div onclick="bad()" id="outside" data-file="0" style="font-size:16px;position:fixed;background:url(https://unsafe.test/)">',
    '<table cellpadding="6" style="color:#123456;width:100%"><tr><td colspan="2"><strong>你好</strong></td></tr></table>',
    '<a target="_top" href="https://example.test/path?q=1&amp;k=2" ping="https://unsafe.test/">阅读</a>',
    '<a href="mailto:test+one@example.test?bcc=spy@example.test&amp;body=no">回复</a>',
    '<a href="jav&#x61;script:alert(1)">bad</a><a href="file:///hello">file</a>',
    '<form action="https://unsafe.test/"><input autofocus name="pw"><button>send</button></form>',
    '<iframe src="https://unsafe.test/"></iframe><svg><image href="https://unsafe.test/"/></svg>',
    '<img onerror="bad()" srcset="https://unsafe.test/" data-remote="https://unsafe.test/" data-file="0">',
    '</div>',
  ].join(''))
  assert.equal(hasRemoteImages, undefined)
  assert.match(html, /<td colspan="2"><strong>你好<\/strong><\/td>/)
  assert.match(html, /font-size:16px/)
  assert.match(html, /color:#123456;width:100%/)
  assert.match(html, /data-link="https:\/\/example.test\/path\?q=1&amp;k=2"/)
  assert.match(html, /data-link="mailto:test\+one@example.test"/)
  assert.doesNotMatch(html, /unsafe|onclick|onerror|script|target=|href=|src=|srcset| id=|position|bcc=|file:|data-(?:remote|file)|<(?:form|button|input|iframe|svg|style|meta|base)/i)
})

test('reading defaults to HTML and loads remote media only for eligible messages', () => {
  const mail = { html: '<p>正文</p>', folder: 'inbox', hasRemoteImages: true }
  const local = '/mail-body.html'
  assert.equal(readerSource(mail, {}), local + '?images=1')
  assert.equal(readerSource(mail, { readingFormat: 'html', externalImages: true }), local + '?images=1')
  assert.equal(readerSource(mail, { externalImages: false }), local)
  assert.equal(readerSource({ ...mail, folder: 'junk' }, { externalImages: true }), local)
  assert.equal(readerSource({ ...mail, hasRemoteImages: undefined }, {}), local)
  assert.equal(readerSource({ ...mail, html: undefined }, {}), undefined)
  assert.equal(readerSource(mail, { readingFormat: 'plain', externalImages: true }), undefined)
})

test('only HTTPS image metadata survives and enabling images cannot unlock other protocols', () => {
  const source = [
    '<img src="https://images.example.test/a" alt="茶">',
    '<img src="http://images.example.test/insecure">',
    '<img src="https://pass@images.example.test/ambiguous">',
    '<img src="//images.example.test/relative">',
    '<img src="data:image/svg+xml;base64,AAAA">',
    '<img src="data:image/png;base64,AAAA">',
  ].join('')
  const { html, hasRemoteImages } = prepareHtml(source)
  assert.equal(hasRemoteImages, true)
  assert.match(html, /alt="茶" data-remote="https:\/\/images.example.test\/a"/)
  assert.match(html, /data-inline="data:image\/png;base64,AAAA"/)
  assert.doesNotMatch(html, / src=|insecure|ambiguous|relative|svg/)
  const remote = 'https://images.example.test/a'
  assert.equal(imageSource({ remote }, [], false, new Map()), undefined)
  assert.equal(imageSource({ remote }, [], true, new Map()), remote)
  for (const input of ['http://images.example.test', 'file:///a', '//test', 'data:image/svg+xml;base64,AAAA'])
    assert.equal(imageSource({ remote: input }, [], true, new Map()), undefined)
  for (const input of ['javascript:void(0)', 'https://example.test@bad.test', 'mailto:a@b.test?bcc=foo@c.test'])
    assert.equal(linkAction(input), undefined)
  assert.equal(linkAction(remote).url.href, remote)
  assert.deepEqual(linkAction('mailto:alice@example.test'), { type: 'write', address: 'alice@example.test' })
})

test('MIME alternatives retain the plain body and map raster CIDs to the right attachment', async () => {
  const source = Buffer.from([
    'Content-Type: multipart/related; boundary="outer"', 'MIME-Version: 1.0', 'Bcc: hidden@example.test', '',
    '--outer', 'Content-Type: multipart/alternative; boundary="inner"', '',
    '--inner', 'Content-Type: text/plain; charset=utf-8', '', '纯文本正文',
    '--inner', 'Content-Type: text/html; charset=utf-8', '',
    '<p>HTML 正文</p><img src="cid:art%40example.test"><img src="cid:drawing">',
    '--inner--',
    '--outer', 'Content-Type: image/svg+xml', 'Content-ID: <drawing>', '', '<svg/>',
    '--outer', 'Content-Type: image/png', 'Content-ID: <art@example.test>',
    'Content-Transfer-Encoding: base64', '', 'AAAA', '--outer--', '',
  ].join('\r\n'))
  const message = await readMime({ folder: 'inbox' }, source)
  assert.equal(message.body.trim(), '纯文本正文')
  assert.equal(message.bcc, undefined)
  assert.match(message.html, /<p>HTML 正文<\/p><img data-file="1" \/>/)
  assert.doesNotMatch(message.html, /data-file="0"| src=|cid:|base64/)
  const files = message.files.map(f => new File([Buffer.from(f.base64, 'base64')], f.name, { type: f.type }))
  const objects = new Map()
  try {
    assert.equal(imageSource({ file: '0' }, files, true, objects), undefined)
    const local = imageSource({ file: '1' }, files, false, objects)
    assert.match(local, /^blob:/)
    assert.equal(imageSource({ file: '1' }, files, false, objects), local)
    assert.equal(objects.size, 1)
  } finally {
    for (const url of objects.values()) URL.revokeObjectURL(url)
  }
})

test('Bcc recipients are read only on the mailbox owner’s Sent copy', () => {
  const meta = { envelope: {
    from: [{ address: 'me@example.test' }],
    bcc: [{ address: 'one@example.test' }, { address: 'two@example.test' }],
  } }
  const owner = 'ME@example.test'
  assert.equal(summary(meta, 'sent', '1', owner).bcc, 'one@example.test, two@example.test')
  assert.equal(summary(meta, 'sent', '1', 'other@example.test').bcc, undefined)
  assert.equal(summary(meta, 'sent', '1').bcc, undefined)
  for (const folder of ['inbox', 'trash', 'archive', 'junk', 'custom-foo'])
    assert.equal(summary(meta, folder, '1', owner).bcc, undefined)
})

test('oversize and overly complex alternatives fall back to text', () => {
  assert.deepEqual(prepareHtml(false), {})
  assert.deepEqual(prepareHtml('<img>'.repeat(101)), {})
  assert.deepEqual(prepareHtml('茶'.repeat(800000)), {})
  assert.deepEqual(prepareHtml('<p>x</p>'.repeat(18001)), {})
})

test('only the script-free message frame can be embedded and its default CSP blocks external images', async t => {
  const api = Object.assign((_req, _res, next) => next(), { close: async () => {} })
  const server = serveApp(api, undefined, new URL('../../public/', import.meta.url))
  t.after(() => server.close())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  const app = await fetch(base + '/healthz')
  assert.equal(app.headers.get('x-frame-options'), 'DENY')
  assert.match(app.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.match(app.headers.get('content-security-policy'), /media-src blob:;/)
  await app.text()
  for (const suffix of ['', '?images=1']) {
    const response = await fetch(base + '/mail-body.html' + suffix)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(response.headers.get('x-frame-options'), 'SAMEORIGIN')
    const csp = response.headers.get('content-security-policy')
    assert.match(csp, /sandbox allow-same-origin; default-src 'none'/)
    assert.match(csp, /frame-ancestors 'self'/)
    assert.match(csp, /form-action 'none'/)
    assert.doesNotMatch(csp, /media-src/)
    assert.equal(csp.includes('https:'), !!suffix)
    assert.doesNotMatch(await response.text(), /<script|<iframe|<form|<img/i)
  }
})
