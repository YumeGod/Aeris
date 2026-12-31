import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

test('预构建包只包含运行文件，安装向导无需重新构建，校验和匹配', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'aeris-package-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const put = (path, data = '') => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true })
    writeFileSync(join(cwd, path), data)
  }
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url)))
  const files = [
    'LICENSE',
    'config/aeris.config.example.json',
    'package-lock.json',
    'package.json',
    'server/start.mjs',
    'server/setup.mjs',
    'server/check-config.mjs',
    'server/api/router.mjs',
    'dist/index.html',
    'dist/mail-body.html',
    'dist/assets/main.js',
    'dist/fonts/Nunito-OFL.txt',
    'dist/pdfjs/LICENSE',
    'dist/pdfjs/wasm/LICENSE_PDFJS_QCMS',
    'dist/pdfjs/legacy/build/pdf.worker.min.mjs',
  ]
  for (const file of files) put(file)
  put('package.json', JSON.stringify(pkg))
  put('package-lock.json', readFileSync(new URL('../../package-lock.json', import.meta.url)))
  for (const file of [
    'aeris.config.json',
    'config/aeris.config.json',
    'config/.env',
    'config/.env.example',
    'config/prettier.json',
    'config/eslint.config.mjs',
    'dist/.hidden.js',
    'dist/private.key',
    'server/accounts.sqlite',
    'server/node_modules/extra.mjs',
    'release/other',
  ]) {
    put(file)
  }
  symlinkSync('../aeris.config.json', join(cwd, 'dist/link.js'))
  const pack = () =>
    execFileSync(process.execPath, [fileURLToPath(new URL('../../scripts/release-pack.mjs', import.meta.url))], {
      cwd,
      stdio: 'pipe',
    })
  pack()
  const name = 'aeris-' + pkg.version
  const archive = name + '.tar.gz'
  const path = join(cwd, 'release', archive)
  const digest = createHash('sha256').update(readFileSync(path)).digest('hex')
  assert.equal(readFileSync(join(cwd, 'release/SHA256SUMS'), 'utf8'), digest + '  ' + archive + '\n')
  const listing = execFileSync('tar', ['-tzf', path], { encoding: 'utf8' }).trim().split('\n')
  assert.deepEqual(listing.filter(item => !item.endsWith('/')).sort(), files.map(file => name + '/' + file).sort())
  const packed = JSON.parse(execFileSync('tar', ['-xOzf', path, name + '/package.json']))
  assert.deepEqual(packed.scripts, {
    start: 'node server/start.mjs',
    setup: 'node server/setup.mjs',
    'config:check': 'node server/check-config.mjs',
  })
  assert.deepEqual(packed.dependencies, pkg.dependencies)
  assert.equal(packed.prettier, undefined)
  assert.equal(readFileSync(join(cwd, 'release/other'), 'utf8'), '')
  rmSync(join(cwd, 'dist/index.html'))
  assert.throws(pack, /index\.html/)
  put('dist/index.html')
  renameSync(join(cwd, 'config'), join(cwd, 'outside'))
  symlinkSync('outside', join(cwd, 'config'), 'dir')
  assert.throws(pack, /配置目录不能是符号链接/)
})
