import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../../scripts/publish-release.sh', import.meta.url))
const digest = 'ghcr.io/example/aeris@sha256:' + 'b'.repeat(64)

// Only local stand-ins for gh and docker. Never inherit credentials.
function publish(t, scenario = '', version = '1.2.3') {
  const cwd = mkdtempSync(join(tmpdir(), 'aeris-publish-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const put = (file, contents) => writeFileSync(join(cwd, file), contents, { mode: 0o700 })
  mkdirSync(join(cwd, 'release'))
  const archive = 'aeris-' + version + '.tar.gz'
  put('release/' + archive, scenario === 'corrupt' ? 'changed' : 'bundle')
  put('release/SHA256SUMS', createHash('sha256').update('bundle').digest('hex') + '  ' + archive + '\n')
  put('release/image.tar', 'image')
  put('trace', '')
  put(
    'gh',
    `#!/bin/bash
echo "gh $*" >> "$TRACE"
case "$1 $2" in
  "api --paginate") if [[ $CASE == duplicate ]]; then echo "v$VERSION"; fi ;;
  "api repos/Example/Aeris/commits/refs/tags/v$VERSION")
    if [[ $CASE == moved || ( $CASE == late && -e pushed ) ]]; then echo other; else echo "$GITHUB_SHA"; fi ;;
  "release create") ;;
  *) exit 2 ;;
esac
`,
  )
  put(
    'docker',
    `#!/bin/bash
echo "docker $*" >> "$TRACE"
case "$1" in
  login) read -r token; [[ $token == dummy ]] ;;
  load|tag|logout) ;;
  push) touch pushed ;;
  pull)
    if [[ $CASE == denied ]]; then echo "denied"; exit 1; fi
    if [[ ! -e pushed && $CASE != conflict && $CASE != retry ]]; then echo "manifest unknown"; exit 1; fi ;;
  image)
    case "$4" in
      *revision*) if [[ $CASE == revision ]]; then echo other; else echo "$GITHUB_SHA"; fi ;;
      *version*) if [[ $CASE == version ]]; then echo other; else echo "$VERSION"; fi ;;
      *RepoDigests*) echo "${digest}" ;;
      *Id*) if [[ $CASE == conflict && $5 == ghcr.io/* ]]; then echo other; else echo tested; fi ;;
      *) exit 2 ;;
    esac ;;
  *) exit 2 ;;
esac
`,
  )
  const result = spawnSync('bash', [script], {
    cwd,
    env: {
      PATH: cwd + ':/usr/bin:/bin:/sbin',
      GH_TOKEN: 'dummy',
      GITHUB_REPOSITORY: 'Example/Aeris',
      GITHUB_SERVER_URL: 'https://github.com',
      GITHUB_REF: (scenario === 'branch' ? 'refs/heads/v' : 'refs/tags/v') + version,
      GITHUB_EVENT_NAME: scenario === 'manual' ? 'workflow_dispatch' : 'push',
      GITHUB_SHA: 'a'.repeat(40),
      GITHUB_ACTOR: 'example',
      VERSION: version,
      CASE: scenario,
      TRACE: join(cwd, 'trace'),
    },
    encoding: 'utf8',
  })
  return { ...result, trace: readFileSync(join(cwd, 'trace'), 'utf8') }
}

test('发布测试过的镜像、版本包和校验文件，正确区分正式与预发布', t => {
  for (const version of ['1.2.3', '1.2.3-rc.1']) {
    const { status, trace, stderr } = publish(t, '', version)
    assert.equal(status, 0, stderr)
    assert.ok(trace.includes('docker push ghcr.io/example/aeris:' + version))
    assert.ok(trace.includes('gh release create v' + version))
    assert.ok(trace.includes('AERIS_IMAGE=' + digest))
    assert.ok(trace.includes('aeris-' + version + '.tar.gz SHA256SUMS'))
    assert.ok(trace.includes('--verify-tag --generate-notes'))
    assert.equal(trace.includes('--prerelease --latest=false'), version.includes('-'))
    assert.doesNotMatch(trace, /dummy|:latest\b/)
  }
})

test('手动演练、标签移动、重复版本、损坏的包、镜像冲突或权限失败不能写入', t => {
  for (const [scenario, failure] of Object.entries({
    manual: /version tag push/,
    branch: /version tag push/,
    moved: /tested commit/,
    duplicate: /already exists/,
    corrupt: /checksum mismatch/,
    revision: /revision mismatch/,
    version: /version mismatch/,
    conflict: /Different image/,
    denied: /denied/,
  })) {
    const { status, trace, stderr } = publish(t, scenario)
    assert.notEqual(status, 0, scenario)
    assert.match(stderr, failure, scenario)
    assert.doesNotMatch(trace, /docker push|gh release create/, scenario)
  }
})

test('镜像上传后再次检查标签，重试时只接受同一镜像', t => {
  const late = publish(t, 'late')
  assert.notEqual(late.status, 0)
  assert.match(late.trace, /docker push/)
  assert.doesNotMatch(late.trace, /gh release create/)
  const retry = publish(t, 'retry')
  assert.equal(retry.status, 0, retry.stderr)
  assert.doesNotMatch(retry.trace, /docker push/)
  assert.match(retry.trace, /gh release create/)
})
