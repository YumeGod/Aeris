#!/bin/zsh
set -e
cd "${0:A:h}"
url='http://127.0.0.1:5173/'
if /usr/bin/curl --silent --fail --max-time 2 "$url" | /usr/bin/grep -q '<title>Aeris 邮箱</title>'; then
  /usr/bin/open "$url"
  exit 0
fi
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v npm >/dev/null && [[ -s "$HOME/.nvm/nvm.sh" ]]; then
  source "$HOME/.nvm/nvm.sh"
fi
if ! command -v npm >/dev/null; then
  print '未找到 npm。请安装 Node.js 24 后重试。'
  exit 1
fi
if [[ ! -x node_modules/.bin/vite || ! -d node_modules/imapflow || ! -d node_modules/nodemailer || ! -d node_modules/mailparser || ! -d node_modules/ipaddr.js || ! -d node_modules/jose || ! -d node_modules/zod ]]; then
  npm ci
fi
npm run build
print 'Aeris 会在默认浏览器中打开。按 Ctrl + C 可停止本地服务并断开邮箱。'
export PORT=5173
exec node server/start.mjs --open
