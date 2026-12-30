import { runtimeSettings } from './config/setup-store.mjs'
import { adminSettings } from './config/site.mjs'

// Wizard installations also check SQLite metadata in read-only mode.
try {
  const { env, policy } = runtimeSettings()
  const { domain, providers, allowImap, allowCustom, presets } = policy
  const { adminKey, backupAt } = adminSettings(policy, env)
  const methods = [
    ['自有邮箱', domain ? '@' + domain.name + (domain.mailcow ? '（已配置注册接口）' : '（仅登录）') : null],
    ['Google', providers.includes('google') && 'OAuth'],
    ['Microsoft', providers.includes('microsoft') && 'OAuth'],
    ['其他邮箱', allowImap && (Object.keys(presets).length + ' 个预设' + (allowCustom ? '，允许自定义服务器' : '，仅限预设'))],
  ]
  console.log('登录配置检查通过（未连接邮件服务器或验证授权）')
  for (const [name, detail] of methods) console.log(detail ? '✓ ' + name + ' · ' + detail : '– ' + name + ' 已关闭')
  const { registration, login, send } = policy.rateLimits
  console.log('✓ 每分钟上限 · 注册 ' + registration + ' · 登录 ' + login + ' · 发信 ' + send)
  console.log(adminKey ? '✓ 站长后台 · 已启用 /admin' : '– 站长后台已关闭')
  if (adminKey) {
    console.log(domain?.management || domain?.mailcow ? '✓ 域名邮箱管理 · 已配置' : '– 未配置域名邮箱管理')
    console.log(backupAt ? '最近上报备份时间 ' + new Date(backupAt).toISOString() : '– 备份时间未上报')
  }
  if (domain?.recovery) console.log('✓ 自有邮箱密码找回 · mailcow 已配置')
  else if (domain?.passwordRecovery === 'mailcow')
    console.warn('! 自有邮箱密码找回已开启，待配置 domain.mailcow.origin 和 AERIS_MAILCOW_RECOVERY_KEY 或 domain.mailcow.recoveryKey。配置完成前请联系管理员重设密码。')
  else if (domain) console.log('– 自有邮箱密码找回已关闭')
} catch (error) {
  console.error('登录配置检查失败。' + error.message)
  process.exitCode = 1
}
