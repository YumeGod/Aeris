import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { basename, join } from 'node:path'
import { releaseVersion } from './release-version.mjs'

// Start with an empty directory: never archive the checkout, local settings or previous builds.
const name = 'aeris-' + releaseVersion()
const archive = name + '.tar.gz'
fs.mkdirSync('release', { recursive: true })
if (!fs.lstatSync('release').isDirectory()) throw Error('发布目录不能是符号链接')
const staging = fs.mkdtempSync('release/.pack-')
const root = join(staging, name)
const asset = /^(?:LICENSE(?:_\w+)?|.+\.(?:html|js|mjs|css|woff2|png|jpg|svg|wasm|icc|pfb|ttf|bcmap)|.+-OFL\.txt)$/

try {
  if (!fs.lstatSync('config').isDirectory()) throw Error('配置目录不能是符号链接')
  fs.mkdirSync(join(root, 'config'), { recursive: true })
  for (const file of ['LICENSE', 'config/aeris.config.example.json', 'package-lock.json', 'package.json']) {
    if (!fs.lstatSync(file).isFile()) throw Error('发布文件必须为普通文件 ' + file)
    fs.copyFileSync(file, join(root, file))
  }
  const manifest = join(root, 'package.json')
  const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'))
  // The source checkout rebuilds before setup. This bundle already contains the tested client.
  const { start, setup, 'config:check': check } = pkg.scripts
  pkg.scripts = { start, setup, 'config:check': check }
  delete pkg.prettier
  fs.writeFileSync(manifest, JSON.stringify(pkg, null, 2) + '\n')

  for (const dir of ['dist', 'server']) {
    fs.cpSync(dir, join(root, dir), {
      recursive: true,
      filter(path) {
        const file = basename(path)
        if (file.startsWith('.') || file === 'node_modules') return false
        const stat = fs.lstatSync(path)
        return stat.isDirectory() || (stat.isFile() && (dir === 'server' ? file.endsWith('.mjs') : asset.test(file)))
      },
    })
  }
  for (const file of [
    'dist/index.html',
    'dist/mail-body.html',
    'server/start.mjs',
    'server/setup.mjs',
    'server/check-config.mjs',
  ]) {
    if (!fs.lstatSync(join(root, file), { throwIfNoEntry: false })?.isFile()) throw Error('缺少发布文件 ' + file)
  }
  execFileSync('tar', ['-czf', archive, name], { cwd: staging, env: { ...process.env, COPYFILE_DISABLE: '1' } })
  const digest = createHash('sha256')
    .update(fs.readFileSync(join(staging, archive)))
    .digest('hex')
  fs.writeFileSync(join(staging, 'SHA256SUMS'), digest + '  ' + archive + '\n')
  for (const file of [archive, 'SHA256SUMS']) fs.renameSync(join(staging, file), join('release', file))
  console.log('release/' + archive)
} finally {
  fs.rmSync(staging, { recursive: true, force: true })
}
