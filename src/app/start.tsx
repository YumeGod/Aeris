// Keep the cascade stable across lazy routes and the login-to-inbox transition.
import '../styles/typography.css'
import '../styles/glass.css'
import '../components/passwordEye.css'
import '../features/auth/factor.css'
import '../features/settings/quota.css'
import '../components/glassSelect.css'
import '../features/settings/settings.css'
import '../features/auth/connect.css'
import '../features/auth/login.css'
import '../features/settings/migration.css'
import '../features/settings/accountSettings.css'
import '../features/settings/automation.css'
import '../features/reader/letterTools.css'
import '../features/composer/composer.css'
import '../features/mailbox/labels.css'
import '../features/contacts/addressBook.css'
import '../features/mailbox/batch.css'
import '../features/reader/htmlMessage.css'
import '../features/reader/addresses.css'
import '../features/mailbox/remoteMail.css'
import '../features/mailbox/mailStatus.css'
import '../features/mailbox/mailRow.css'
import '../styles/app.css'
import '../styles/polish.css'
import '../styles/liquid.css'
import '../styles/studio.css'
import '../features/mailbox/search.css'
import '../glass/popupOptics.css'
import '../features/mailbox/railGroups.css'
import '../features/mailbox/webmail.css'
import '../features/agenda/planner.css'

import { useLanguage } from '../components/LanguageSwitch'
import { onLanguageChange, restoreLanguage, subscribeLanguage, t } from '../locales/i18n'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { StartupError, Welcome } from '../features/auth/Login'
import type { Mailbox } from '../domain/model'
import { preview, previewEntry } from '../services/preview'
import { bootstrap, clearProtectedDrafts, selectOnLogin } from '../services/persistence'

const rain = Array.from({ length: 46 }, (_, n) => (
  <i
    key={n}
    style={{
      left: ((n * 47.241) % 105) + '%',
      height: 14 + ((n * 13) % 50),
      animationDuration: 3 + (n % 8) * 0.63 + 's',
      animationDelay: -((n * 6.1) % 8) + 's',
      opacity: 0.18 + (n % 5) * 0.11,
    }}
  />
))

// Fetch the workspace in parallel with authentication. The opening animation
// must have both the login card and the destination pane mounted together.
const workspace = () => import('./main')
function prepareWorkspace() {
  void workspace().catch(() => {}) // A failed import is handled on entry below.
}

function App({ initial, ticket, restored }: { initial: Mailbox[]; ticket?: string; restored?: typeof import('./main') }) {
  useLanguage()
  const [loaded, setLoaded] = useState(restored)
  const [failed, setFailed] = useState(false)
  const Aeris = loaded?.Aeris
  const [boxes, setBoxes] = useState(initial)
  const [view, setView] = useState<'login' | 'opening' | 'inbox'>(!initial.length || ticket || previewEntry() ? 'login' : 'inbox')
  useEffect(() => {
    if (previewEntry()) history.replaceState(null, '', '/')
  }, [])
  const [callback, setCallback] = useState(ticket)
  const [loginReason, setLoginReason] = useState('')
  const enter = (box: Mailbox) => {
    selectOnLogin(box)
    setBoxes([box, ...boxes.filter(b => b.id !== box.id)])
    setView('opening')
    if (!loaded) void workspace().then(setLoaded, () => setFailed(true))
  }
  const done = () => {
    setCallback(undefined)
    setLoginReason('')
    setView('inbox')
  }
  if (failed) return <StartupError rain={rain} retry={async () => location.reload()} />
  return <>
    {view !== 'login' && Aeris && <Aeris rain={rain} sessionEvents={sessionEvents} initial={boxes} arriving={view === 'opening'} onRelogin={(remaining, reason) => {
      setBoxes(remaining)
      setLoginReason(reason)
      setView('login')
    }} onEmpty={() => {
      setBoxes([])
      setView('login')
    }} />}
    {view !== 'inbox' && <Welcome boxes={boxes} reason={loginReason} ticket={callback} rain={rain}
      prepare={prepareWorkspace} opening={view === 'opening'} enter={enter} done={Aeris ? done : undefined} cancel={done}/>}
  </>
}

const app = createRoot(document.getElementById('root')!)
const setupPage = location.pathname === '/setup'
const adminPage = /^\/admin\/?$/.test(location.pathname)
function updateTitle() {
  document.title = setupPage ? t('安装 Aeris') : adminPage
    ? preview ? t('Aeris 站点管理 · 本地模拟') : t('Aeris 站点管理')
    : preview ? t('Aeris 邮箱 · 本地模拟') : t('Aeris 邮箱')
}
subscribeLanguage(updateTitle)
window.addEventListener('languagechange', onLanguageChange)
// Other tabs must re-check the authenticated session immediately on sign-out,
// without passing credentials, mail content or addresses between tabs.
const sessionEvents = typeof BroadcastChannel === 'function' ? new BroadcastChannel('aeris-session') : null
sessionEvents?.addEventListener('message', event => {
  if (event.data?.removed && event.data.account) clearProtectedDrafts(event.data.account)
})
const ticket = /^#aeris-oauth=([a-zA-Z0-9_-]+)$/.exec(window.location.hash)?.[1]
if (ticket) history.replaceState(null, '', '/')
window.addEventListener('pageshow', e => { if (e.persisted) window.location.reload() })
async function boot() {
  try {
    const boxes = await bootstrap(prepareWorkspace)
    const restored = boxes.length ? await workspace().catch(() => undefined) : undefined
    if (boxes.length && !restored) {
      app.render(<StartupError rain={rain} retry={async () => location.reload()} />)
      return
    }
    app.render(<App initial={boxes} ticket={ticket} restored={restored} />)
  } catch {
    app.render(<StartupError rain={rain} retry={boot} />)
  }
}
async function start() {
  await restoreLanguage()
  updateTitle()
  if (setupPage) {
    void import('../features/setup/Setup').then(({ Setup }) => app.render(<Setup rain={rain} />)).catch(() => {
      app.render(<StartupError rain={rain} retry={async () => location.reload()} />)
    })
  } else if (adminPage) {
    void import('../features/admin/Admin').then(({ Admin }) => app.render(<Admin />)).catch(() => {
      app.render(<main className="mail" style={{ padding: 36 }}>{t('管理界面载入失败，请刷新重试。')}</main>)
    })
  } else void boot()
}
void start()
