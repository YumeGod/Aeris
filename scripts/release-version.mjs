import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { valid } from 'semver'

// One canonical spelling must work for npm, the Git tag and the container tag.
export function releaseVersion(tag, root = process.cwd()) {
  const read = file => JSON.parse(readFileSync(join(root, file), 'utf8'))
  const { version } = read('package.json')
  const lock = read('package-lock.json')
  if (typeof version !== 'string' || version.length > 128 || valid(version) !== version) {
    throw new Error('请使用不含构建元数据的语义化版本号，例如 1.2.3 或 1.2.3-rc.1。')
  }
  if (lock.version !== version || lock.packages?.['']?.version !== version) {
    throw new Error('package.json 和 package-lock.json 版本不一致，请同步后再发布。')
  }
  if (tag !== undefined && tag !== 'v' + version) {
    throw new Error('标签与项目版本不一致，预期 v' + version)
  }
  return version
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.length > 3) throw new Error('用法：npm run release:check -- [v版本号]')
  console.log(releaseVersion(process.argv[2]))
}
