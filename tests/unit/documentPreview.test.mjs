import { test } from 'node:test'
import assert from 'node:assert/strict'
import { crc32, deflateRawSync } from 'node:zlib'
import { documentKind, readDocument } from '../../src/features/attachments/documentPreview.ts'

// Keep the fixture writer independent of the browser's archive reader.
function archive(name, files, { stored = false, flags = 0, declared, broken = false } = {}) {
  const data = [], index = []
  let offset = 0
  for (const [path, text] of files) {
    const filename = Buffer.from(path), bytes = Buffer.from(text)
    const body = stored ? bytes : deflateRawSync(bytes)
    const local = Buffer.alloc(30), record = Buffer.alloc(46)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags | 0x800, 6)
    local.writeUInt16LE(stored ? 0 : 8, 8)
    local.writeUInt32LE(broken ? 1 : crc32(bytes), 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(declared ?? bytes.length, 22)
    local.writeUInt16LE(filename.length, 26)
    record.writeUInt32LE(0x02014b50)
    local.copy(record, 6, 4)
    record.writeUInt32LE(offset, 42)
    data.push(local, filename, body)
    index.push(record, filename)
    offset += local.length + filename.length + body.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(Buffer.concat(index).length, 12)
  end.writeUInt32LE(offset, 16)
  return new File([...data, ...index, end], name, { type: 'application/zip' })
}

const word = content => ['word/document.xml', '<w:document><w:body>' + content + '</w:body></w:document>']
const paragraph = text => '<w:p><w:r><w:t>' + text + '</w:t></w:r></w:p>'

test('文档格式按扩展名和 MIME 识别，损坏或未知文件拒绝预览', async () => {
  assert.equal(documentKind({ name: '附件.DOCX', type: 'application/zip' }), 'docx')
  assert.equal(documentKind({ name: '附件', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'xlsx')
  assert.equal(documentKind({ name: '旧文件.xls', type: 'application/vnd.ms-excel' }), undefined)
  await assert.rejects(readDocument(new File(['abc'], 'bad.xlsx')), /^Error: invalid$/)
  await assert.rejects(readDocument(new File(['abc'], 'old.ppt')), /^Error: unsupported$/)
  await assert.rejects(readDocument(archive('fake.docx', [['image.png', 'x']])), /^Error: invalid$/)
})

test('Word 合并多段文本与换行，保留可见链接文字，排除删除内容和嵌入文件', async () => {
  const doc = archive('信.docx', [
    word('<w:p><w:r><w:t>天</w:t><w:br/><w:t>空 &amp; 海</w:t></w:r></w:p>' +
      '<w:del>' + paragraph('删除的内容') + '</w:del>' + paragraph('&lt;img&gt;')),
    ['word/embeddings/data.bin', 'unused'],
  ])
  assert.deepEqual(await readDocument(doc), { kind: 'docx', paragraphs: ['天\n空 & 海', '<img>'], truncated: false })
})

test('Word 预览有段落上限，取消读取及时生效', async () => {
  const doc = archive('long.docx', [word(paragraph('月光').repeat(1001))], { stored: true })
  const output = await readDocument(doc)
  assert.equal(output.paragraphs.length, 1000)
  assert.equal(output.truncated, true)
  await assert.rejects(readDocument(doc, AbortSignal.abort()), { name: 'AbortError' })
})

test('Excel 按可见工作表读取富文本、空列、日期和公式缓存值，不求值公式', async () => {
  const tables = [
    ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="A" Target="/xl/worksheets/sheet2.xml"/>' +
      '<Relationship Id="B" Target="worksheets/sheet1.xml"/></Relationships>'],
    ['xl/workbook.xml', '<workbook><sheets><sheet name="列表" r:id="A"/><sheet name="隐藏" state="hidden" r:id="B"/></sheets></workbook>'],
    ['xl/styles.xml', '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>'],
    ['xl/sharedStrings.xml', '<sst><si><r><t>林</t></r><r><t>乔</t></r><rPh><t>lin</t></rPh></si></sst>'],
    ['xl/worksheets/sheet2.xml', '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c>' +
      '<c r="C1" t="inlineStr"><is><t>录音</t></is></c><c s="1"><v>46297</v></c></row>' +
      '<row hidden="1"><c><v>3</v></c></row><row><c><f>1+2</f><v>5</v></c><c t="b"><v>1</v></c></row>' +
      '</sheetData></worksheet>'],
  ]
  const doc = await readDocument(archive('a.xlsx', tables))
  assert.deepEqual(doc.sheets, [{ name: '列表', rows: [['林乔', '', '录音', '2026-10-02'], ['5', 'TRUE']] }])
})

test('演示文稿遵循幻灯片顺序，仅显示页面文本，不打开外部资源', async () => {
  const page = value => '<p:sld><a:p><a:r><a:t>' + value + '</a:t></a:r></a:p></p:sld>'
  const pages = [
    ['ppt/presentation.xml', '<p:presentation><p:sldId r:id="r2"/><p:sldId r:id="r1"/></p:presentation>'],
    ['ppt/_rels/presentation.xml.rels', '<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/>' +
      '<Relationship Id="r2" Target="slides/slide2.xml"/>' +
      '<Relationship Id="r3" TargetMode="External" Target="https://example.test/"/></Relationships>'],
    ['ppt/slides/slide1.xml', page('结尾')], ['ppt/slides/slide2.xml', page('开场')],
    ['ppt/notesSlides/notesSlide1.xml', page('私有笔记')],
  ]
  assert.deepEqual((await readDocument(archive('a.pptx', pages))).slides, [['开场'], ['结尾']])
})

test('ZIP 目录仅展示名称和大小，内容无需解压，重复路径拒绝预览', async () => {
  const zip = archive('project.zip', [['资料/', ''], ['资料/图纸.svg', '<svg/>']])
  assert.deepEqual((await readDocument(zip)).entries, [
    { name: '资料/', directory: true, size: 0 }, { name: '资料/图纸.svg', directory: false, size: 6 },
  ])
  await assert.rejects(readDocument(archive('a.zip', [['A', '1'], ['A', '2']])), /^Error: invalid$/)
  assert.equal((await readDocument(archive('b.zip', Array.from({ length: 301 }, (_, i) => ['File ' + i, ''])))).truncated, true)
})

test('超限、伪造长度、加密、内容校验错误和 XML 外部实体均安全回退', async () => {
  const files = [word(paragraph('内容'))]
  for (const [options, reason] of [[{ declared: 1 }, 'limit'], [{ declared: 6 * 1024 * 1024 }, 'limit'],
    [{ flags: 1 }, 'encrypted'], [{ broken: true }, 'invalid']]) {
    await assert.rejects(readDocument(archive('doc.docx', files, options)), { message: reason })
  }
  const xml = '<!DOCTYPE document [<!ENTITY ext SYSTEM "https://example.test/">]><document><p><t>&ext;</t></p></document>'
  await assert.rejects(readDocument(archive('bad.docx', [['word/document.xml', xml]])), /^Error: invalid$/)
})
