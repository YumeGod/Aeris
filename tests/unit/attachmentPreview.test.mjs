import { test } from 'node:test'
import assert from 'node:assert/strict'
import { attachmentKind, mediaBlob, readTable, readTextAttachment } from '../../src/features/attachments/attachmentPreview.ts'

const file = (name, content, type = 'application/octet-stream') => new File([content], name, { type })

test('附件预览同时识别邮件和写信上传的格式，不将主动文档当作图片或媒体', async () => {
  for (const [name, kind] of [
    ['开场试听笔记.TXT', 'text'], ['任务.CSV', 'table'], ['book.tsv', 'table'], ['notes.md', 'markdown'],
    ['layout.json', 'source'], ['a.webp', 'image'], ['a.PDF', 'pdf'], ['a.mp4', 'video'], ['a.m4a', 'audio'],
    ['notes.docx', 'docx'], ['表.xlsx', 'xlsx'], ['幻灯片.pptx', 'pptx'], ['a.zip', 'zip'], ['a.bin', 'file'],
  ]) assert.equal(attachmentKind(file(name, '')), kind)
  assert.equal(attachmentKind(file('记录', '', 'text/plain; charset=UTF-8')), 'text')
  for (const name of ['page.html', 'document.svg', 'a.svgz', 'stream.m3u8', 'fake.xml']) {
    assert.equal(attachmentKind(file(name, '', 'image/png')), 'file')
  }
  assert.equal(attachmentKind(file('logo.png', '', 'image/svg+xml')), 'file')
  assert.equal(await mediaBlob(file('logo.png', '<svg onload="foo()">', 'image/png')), undefined)
  assert.equal(await mediaBlob(file('audio.mp3', '<!DOCTYPE html>')), undefined)
  assert.equal(await mediaBlob(file('video.webm', '#EXTM3U\nexample')), undefined)
  assert.equal((await mediaBlob(file('photo.png', Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10))))?.type, 'image/png')
  assert.equal((await mediaBlob(file('music.wav', 'RIFFxxxxWAVEdata')))?.type, 'audio/wav')
  assert.equal((await mediaBlob(file('film.mp4', 'xxxxftypisom')))?.type, 'video/mp4')
})

test('按编码安全解读中英文文本，大小受限且拒绝伪装为文本的二进制内容', async () => {
  const original = '潮汐来信\n\n00:00 保留风声 <b>raw</b>'
  for (const encoding of ['utf8', 'utf16le']) {
    const raw = Buffer.from('\uFEFF' + original.replaceAll('\n', '\r\n'), encoding)
    const result = await readTextAttachment(file('开场试听笔记.txt', raw), 'text')
    assert.equal(result.text, original)
    assert.equal(result.truncated, false)
  }
  const gbk = await readTextAttachment(file('a.txt', Buffer.from('d6d0cec4', 'hex')), 'text')
  assert.equal(gbk.text, '中文')
  const limited = await readTextAttachment(file('a.txt', '水'.repeat(180000)), 'text')
  assert.equal(limited.truncated, true)
  assert.ok(!limited.text.endsWith('\ufffd') && Buffer.byteLength(limited.text) <= 512 * 1024)
  await assert.rejects(readTextAttachment(file('a.txt', 'a\0b'), 'text'), /invalid/)
})

test('表格保留引号、换行、空列、公式原文和分隔符，按行列与单元格限制预览', async () => {
  const sheet = await readTextAttachment(file('现场分工.csv',
    '\ufeff时间,事项,负责人,备注\r\n"13:00","彩排,对谈\r\n声场""测试""",林乔,\r\n13:30,=A2,,\r\n'), 'table')
  assert.deepEqual(sheet.rows, [
    ['时间', '事项', '负责人', '备注'], ['13:00', '彩排,对谈\n声场"测试"', '林乔', ''], ['13:30', '=A2', '', ''],
  ])
  assert.deepEqual((await readTextAttachment(file('a.tsv', 'a\tb'), 'table')).rows, [['a', 'b']])
  assert.deepEqual((await readTextAttachment(file('a.csv', 'a;b'), 'table')).rows, [['a', 'b']])
  assert.deepEqual(readTable('""', ',').rows, [['']])
  for (const source of ['x'.repeat(2049), ','.repeat(32), 'x\n'.repeat(301)]) {
    const result = readTable(source, ',')
    assert.ok(result.truncated)
    assert.ok(result.rows.length <= 300 && result.rows.every(row => row.length <= 32 && row.every(cell => cell.length <= 2048)))
  }
})
