import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, lstatSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { adminSettings, readConfig } from './config.mjs'
import { createVault } from './vault.mjs'

// A key generated for loopback development never becomes the deployment key.
// Keep both the database and key outside the web root and the source tree.
function localKey(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const info = lstatSync(directory)
  if (!info.isDirectory() || info.mode & 0o077) throw Error('本机账户目录须为私有目录。')
  const path = join(directory, 'local.key')
  if (!existsSync(path)) {
    if (existsSync(join(directory, 'aeris.sqlite'))) throw Error('本机密钥缺失，请还原 local.key。')
    writeFileSync(path, randomBytes(32).toString('base64'), { flag: 'wx', mode: 0o600 })
  }
  const file = lstatSync(path)
  if (!file.isFile() || file.mode & 0o077) throw Error('本机密钥文件权限错误。')
  return readFileSync(path, 'utf8').trim()
}

export function createRuntime(env = process.env) {
  const policy = readConfig(env)
  const { adminKey, backupAt } = adminSettings(policy, env)
  const origin = env.AERIS_PUBLIC_ORIGIN || undefined
  if (origin && (!origin.startsWith('https://') || origin !== new URL(origin).origin))
    throw Error('托管模式需要有效的 AERIS_PUBLIC_ORIGIN，须为 HTTPS 来源。')
  if (origin && (!env.AERIS_DATA_DIR || !env.AERIS_MASTER_KEY))
    throw Error('托管模式必须配置独立的 AERIS_DATA_DIR 和 AERIS_MASTER_KEY。')
  const directory = env.AERIS_DATA_DIR || join(homedir(), '.config', 'aeris', 'accounts')
  const masterKey = env.AERIS_MASTER_KEY || localKey(directory)
  if (!env.AERIS_MASTER_KEY && adminKey && Buffer.from(adminKey, 'hex').toString('base64') === masterKey)
    throw Error('AERIS_ADMIN_KEY 不能与账户库主密钥相同。')
  const vault = createVault({ directory, masterKey })
  return { origin, policy, vault, adminKey, backupAt, clients: policy.clients, providers: policy.providers,
    allow: policy.allowCustom ? null : Object.keys(policy.presets) }
}
