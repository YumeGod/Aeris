// Keep the cascade stable across lazy routes and the login-to-inbox transition.
import './glass.css'
import './passwordEye.css'
import './factor.css'
import './quota.css'
import './glassSelect.css'
import './settings.css'
import './connect.css'
import './login.css'
import './migration.css'
import './accountSettings.css'
import './automation.css'
import './letterTools.css'
import './composer.css'
import './labels.css'
import './addressBook.css'
import './batch.css'
import './htmlMessage.css'
import './addresses.css'
import './remoteMail.css'
import './mailStatus.css'
import './mailRow.css'
import './app.css'
import './polish.css'
import './liquid.css'
import './studio.css'
import './search.css'
import './popupOptics.css'
import './railGroups.css'
import './webmail.css'
import './planner.css'

import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { StartupError, Welcome } from './Login'
import type { Mailbox } from './model'
import { preview, previewEntry } from './preview'
import { bootstrap, clearProtectedDrafts, selectOnLogin } from './persistence'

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
if (preview) document.title = 'Aeris 邮箱 · 本地模拟'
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
if (/^\/admin\/?$/.test(location.pathname)) {
  document.title = preview ? 'Aeris 站点管理 · 本地模拟' : 'Aeris 站点管理'
  void import('./admin/Admin').then(({ Admin }) => app.render(<Admin />)).catch(() => {
    app.render(<main className="mail" style={{ padding: 36 }}>管理界面载入失败，请刷新重试。</main>)
  })
} else void boot()
