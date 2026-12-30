// Shared HTTP and validation rules for the mail API.
export const field = (text, max) => typeof text === 'string' && text.length > 0 &&
  text.length <= max && !/[\0-\x1f\x7f]/.test(text)
export function error(publicMessage, status = 400, code = 'INVALID') {
  return Object.assign(new Error(publicMessage), { publicMessage, status, code })
}
export function assert(valid, message = '请求参数不完整，请检查后重试。') {
  if (!valid) throw error(message)
}
export const expired = () => error('登录已过期，请重新登录。', 401, 'DISCONNECTED')

export async function parse(req, max) {
  if (Number(req.headers['content-length']) > max) throw error('请求体过大。', 413)
  const parts = []
  let size = 0
  for await (const part of req) {
    size += part.length
    if (size > max) throw error('请求体过大。', 413)
    parts.push(part)
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString())
  } catch {
    throw error('无效的请求。')
  }
}

export function reply(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
  })
  res.end(JSON.stringify(data))
}

export function requestSource(req, origin, secure) {
  const port = req.socket.localPort
  const host = req.headers.host
  const allowed = ['127.0.0.1', 'localhost'].some(h => host === h + ':' + port)
  if (secure) {
    if (origin !== 'https://' + host || req.headers['x-forwarded-proto'] !== 'https')
      throw error('请求来源不正确。', 403)
  } else if (!allowed || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress))
    throw error('仅允许本机 Aeris 发起请求。', 403)
  const ip = secure && req.headers['x-real-ip'] || req.socket.remoteAddress
  const validRequest = req.method === 'POST' && req.headers.origin === origin &&
    req.headers['x-aeris'] === '1' && req.headers['content-type']?.split(';')[0] === 'application/json'
  return { port, ip, validRequest }
}

// The legacy local OAuth flow uses a narrower cookie path than managed login.
export function mailCookies(req, res, secure, managed) {
  const port = req.socket.localPort
  const prefix = secure ? '__Host-aeris=' : 'aeris_' + port + '='
  const flowPrefix = secure ? '__Host-aeris-flow=' : 'aeris_flow_' + port + '='
  const attributes = secure ? '; Secure; HttpOnly; SameSite=Strict; Path=/' : '; HttpOnly; SameSite=Strict; Path=/api/mail/'
  const cookie = key => req.headers.cookie?.split(/;\s*/).find(v => v.startsWith(key))?.slice(key.length)
  const flowAttributes = secure || managed ? attributes : attributes + 'oauth/'
  const factorCookie = secure ? '__Host-aeris-factor=' : 'aeris_factor_' + port + '='
  return {
    key: cookie(prefix),
    binding: cookie(flowPrefix),
    proof: cookie(factorCookie),
    setSession(key) {
      res.setHeader('Set-Cookie', prefix + key + attributes)
    },
    expireSession() {
      res.setHeader('Set-Cookie', [prefix + attributes + '; Max-Age=0', flowPrefix + flowAttributes + '; Max-Age=0'])
    },
    setFlow(browser) {
      res.setHeader('Set-Cookie', flowPrefix + browser + flowAttributes + '; Max-Age=720')
    },
    setChallenge(browser) {
      res.setHeader('Set-Cookie', factorCookie + browser + attributes + '; Max-Age=180')
    },
    clearChallenge() {
      res.appendHeader('Set-Cookie', factorCookie + attributes + '; Max-Age=0')
    },
  }
}
