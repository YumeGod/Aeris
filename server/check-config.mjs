import { readConfig } from './config.mjs'

// Use the server's normal config loader without opening the vault or contacting providers.
try {
  const { domain, providers, allowImap, allowCustom, presets } = readConfig()
  const methods = [
    ['自有邮箱', domain ? '@' + domain.name + (domain.mailcow ? '（允许注册）' : '（仅登录）') : null],
    ['Google', providers.includes('google') && 'OAuth'],
    ['Microsoft', providers.includes('microsoft') && 'OAuth'],
    ['其他邮箱', allowImap && (Object.keys(presets).length + ' 个预设' + (allowCustom ? '，允许自定义服务器' : '，仅限预设'))],
  ]
  console.log('登录配置检查通过（未连接邮件服务器或验证授权）')
  for (const [name, detail] of methods) console.log(detail ? '✓ ' + name + ' · ' + detail : '– ' + name + ' 已关闭')
  if (domain?.recovery) console.log('✓ 自有邮箱密码找回 · mailcow 已配置')
  else if (domain?.passwordRecovery === 'mailcow')
    console.warn('! 自有邮箱密码找回已开启，待配置 domain.mailcow.origin 和 AERIS_MAILCOW_RECOVERY_KEY 或 domain.mailcow.recoveryKey。配置完成前请联系管理员重设密码。')
  else if (domain) console.log('– 自有邮箱密码找回已关闭')
} catch (error) {
  console.error('登录配置检查失败。' + error.message)
  process.exitCode = 1
}
