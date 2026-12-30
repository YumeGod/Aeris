import { createRuntime } from './server/config/runtime.mjs'
import { defineConfig } from 'vite'
import { createMailApi } from './server/api/router.mjs'

function attach(server) {
  if (process.env.AERIS_PUBLIC_ORIGIN) throw Error('请使用 npm start 启动托管模式。')
  const hosted = createRuntime()
  const api = createMailApi({ hosted })
  server.middlewares.use(api)
  server.httpServer?.once('close', () => void api.close().finally(hosted.vault.close))
}

export default defineConfig({
  plugins: [{ name: 'aeris-mail', configureServer: attach, configurePreviewServer: attach }],
  server: { cors: false, fs: { deny: ['.env', '.env.*', '**/aeris.config*.json', '**/*.sqlite*', '**/*.key', '*.{crt,pem}', '**/.git/**', '**/server/**'] } },
  preview: { cors: false },
})
