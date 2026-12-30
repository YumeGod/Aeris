import { randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { adminSettings, parseConfig, readConfig } from './site.mjs'
import { createVault } from '../storage/vault.mjs'

const project = fileURLToPath(new URL('../../', import.meta.url))
const settingsFile = 'instance.json'
const mailFile = 'aeris.config.json'
const fallback = join(homedir(), '.config', 'aeris')
const manual = env => Object.keys(env).some(key => env[key] &&
  /^AERIS_(?:CONFIG_FILE|PUBLIC_ORIGIN|DATA_DIR|MASTER_KEY|ADMIN_KEY|MAILCOW_.*|INVITE_CODE|(?:MICROSOFT|GOOGLE)_CLIENT_.*)$/.test(key))
const present = path => !!lstatSync(path, { throwIfNoEntry: false })
const localConfig = () => present(join(project, mailFile)) || present(join(fallback, 'accounts'))
const folderName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/)
const origin = z.string().max(255).refine(s => s === '' ||
  (s.startsWith('https://') && URL.canParse(s) && new URL(s).origin === s))
const instance = z.strictObject({
  origin, data: folderName, masterKey: z.string().regex(/^[a-zA-Z0-9+/]{43}=$/),
  adminKey: z.string().regex(/^[a-f0-9]{64}$/).optional(),
})
const failure = code => Object.assign(new Error(code), { setupCode: code })

export function sitePath(env = process.env) {
  const path = env.AERIS_INSTALL_DIR ?? join(fallback, 'installation')
  if (!isAbsolute(path)) throw Error('AERIS_INSTALL_DIR 需要使用绝对路径。')
  return resolve(path)
}

export function freshSite(env = process.env) {
  if (manual(env)) throw Error('本进程已指定站点配置，请在独立环境中运行安装向导。')
  if (!env.AERIS_INSTALL_DIR && localConfig())
    throw Error('发现已有配置或账户库。若需独立安装，请用 AERIS_INSTALL_DIR 指定一个全新目录。')
  const path = sitePath(env)
  if (present(path)) throw Object.assign(Error('安装目录已存在，不会覆盖。请核对安装资料，或指定全新目录。'),
    { setupCode: 'EXISTS' })
  // Secrets must stay out of source control, the web root and Vite's public tree.
  let parent = dirname(path)
  while (!present(parent)) parent = dirname(parent)
  const destination = resolve(realpathSync(parent), relative(parent, path))
  const rel = relative(realpathSync(project), destination)
  if (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
    throw Error('请将 AERIS_INSTALL_DIR 设置在项目目录之外。')
  return path
}

function assertPrivate(path, directory = false) {
  const info = lstatSync(path)
  if (!(directory ? info.isDirectory() : info.isFile()) ||
      (process.platform !== 'win32' && ((info.mode & 0o077) || info.uid !== process.getuid())))
    throw Error('请检查安装目录和配置文件的权限。')
}

function readPrivate(path) {
  assertPrivate(path)
  return JSON.parse(readFileSync(path, 'utf8'))
}

function environment(path, site, backupAt) {
  return {
    AERIS_CONFIG_FILE: join(path, mailFile), AERIS_PUBLIC_ORIGIN: site.origin,
    AERIS_DATA_DIR: join(path, site.data), AERIS_MASTER_KEY: site.masterKey,
    AERIS_ADMIN_KEY: site.adminKey, AERIS_BACKUP_AT: backupAt,
  }
}

// Only the production entry point and config check load a wizard-created
// instance. A Vite development server must never expose a hosted installation.
export function runtimeSettings(env = process.env) {
  if (manual(env) && env.AERIS_INSTALL_DIR) throw Error('请勿将 AERIS_INSTALL_DIR 与手动站点配置混用。')
  const path = sitePath(env)
  if (!env.AERIS_INSTALL_DIR && (env.AERIS_CONFIG_FILE || env.AERIS_DATA_DIR || !present(path)))
    return { env, policy: readConfig(env) }
  if (!env.AERIS_INSTALL_DIR && (manual(env) || localConfig()))
    throw Error('检测到多个站点。请显式指定 AERIS_INSTALL_DIR 或手动部署的 AERIS_CONFIG_FILE。')
  let site, raw
  try {
    assertPrivate(path, true)
    site = instance.parse(readPrivate(join(path, settingsFile)))
    raw = readPrivate(join(path, mailFile))
    // A missing or moved database is not an invitation to create an empty one.
    assertPrivate(join(path, site.data), true)
    const database = join(path, site.data, 'aeris.sqlite')
    assertPrivate(database)
    const db = new DatabaseSync(database, { readOnly: true })
    try {
      db.exec('PRAGMA trusted_schema=OFF')
      if (!db.prepare('SELECT 1 FROM metadata WHERE id = 1').get()) throw Error()
    } finally { db.close() }
  } catch {
    throw Error('安装资料不完整或权限不正确，请核对配置和账户库备份。')
  }
  const settings = environment(path, site, env.AERIS_BACKUP_AT)
  return { env: settings, policy: parseConfig(raw, settings) }
}

const form = z.strictObject({ origin, data: folderName, admin: z.boolean(), config: z.unknown() })
export function validateSite(input, adminKey) {
  const parsed = form.safeParse(input)
  if (!parsed.success) throw failure('SITE')
  const { config, admin, origin: url, data } = parsed.data
  if (admin && !adminKey) throw failure('CONFIG')
  const env = { AERIS_PUBLIC_ORIGIN: url, AERIS_ADMIN_KEY: admin ? adminKey : undefined }
  try {
    const policy = parseConfig(config, env)
    if (policy.domain?.mailcow && !policy.domain.mailcow.inviteCode) throw failure('INVITE')
    adminSettings(policy, env)
  } catch (error) {
    if (error.setupCode) throw error
    const reason = String(error.message)
    if (reason.includes('oauth.google')) throw failure('GOOGLE')
    if (reason.includes('oauth.microsoft')) throw failure('MICROSOFT')
    if (reason.includes('mailcow')) throw failure('MAILCOW')
    if (reason.includes('external')) throw failure('EXTERNAL')
    if (reason.includes('domain')) throw failure('DOMAIN')
    throw failure('CONFIG')
  }
  return { config, site: { origin: url, data, ...(admin && { adminKey }) } }
}

export function installSite(path, input, adminKey) {
  const { config, site } = validateSite(input, adminKey)
  site.masterKey = randomBytes(32).toString('base64')
  // mkdir without recursive is the cross-process, no-overwrite claim. There
  // is never a write into an existing directory, even after a failed setup.
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  try { mkdirSync(path, { mode: 0o700 }) } catch (err) {
    if (err.code === 'EEXIST') throw failure('EXISTS')
    throw err
  }
  const save = (name, data) => writeFileSync(join(path, name), JSON.stringify(data, null, 2) + '\n',
    { flag: 'wx', mode: 0o600, flush: true })
  const vault = createVault({ directory: join(path, site.data), masterKey: site.masterKey })
  try {
    if (!vault.healthy()) throw failure('WRITE')
  } finally { vault.close() }
  save(mailFile, config)
  // Publish the master key and site settings last. A partial directory can
  // never be mistaken for a ready deployment by the normal startup path.
  save(settingsFile, site)
}
