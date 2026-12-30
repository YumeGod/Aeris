import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { releaseVersion } from '../../scripts/release-version.mjs'

function fixture(t, version, locked = version, rootVersion = version) {
  const dir = mkdtempSync(join(tmpdir(), 'aeris-version-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version }))
  writeFileSync(
    join(dir, 'package-lock.json'),
    JSON.stringify({ version: locked, packages: { '': { version: rootVersion } } }),
  )
  return dir
}

test('正式版和预发布版的标签精确匹配项目版本', t => {
  for (const version of ['0.1.0', '1.2.3', '2.0.0-rc.1', '3.0.0-beta.2']) {
    const root = fixture(t, version)
    assert.equal(releaseVersion(undefined, root), version)
    assert.equal(releaseVersion('v' + version, root), version)
    for (const tag of ['', version, 'v9.9.9', 'v' + version + '\n', 'v' + version + '/test']) {
      assert.throws(() => releaseVersion(tag, root), /标签/)
    }
  }
})

test('拒绝无效版本、非规范写法和不能作为镜像标签的版本', t => {
  for (const version of ['1.2', '01.2.3', 'v1.2.3', '1.2.3-01', '1.2.3+build', '1.2.3-' + 'a'.repeat(123), null]) {
    assert.throws(() => releaseVersion(undefined, fixture(t, version)), /语义化版本号/)
  }
})

test('锁文件的两处版本号均须一致', t => {
  const version = '1.2.3'
  for (const root of [fixture(t, version, '1.2.2'), fixture(t, version, version, '1.2.2')]) {
    assert.throws(() => releaseVersion('v' + version, root), /package-lock/)
  }
})
