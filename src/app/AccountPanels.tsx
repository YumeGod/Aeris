import type { RefObject } from 'react'
import { t as tr } from '../locales/i18n'
import { dismissDialog } from '../components/dialog'
import type { Mailbox } from '../domain/model'
import { Connect } from '../features/auth/Connect'
import { AddAccount } from '../features/auth/Login'
import { Settings } from '../features/settings/Settings'
import { clearProtectedDrafts, runtime, signIn } from '../services/persistence'
import { request } from '../services/remote'
import type { useMailbox } from './useMailbox'
import type { useWebmail } from './useWebmail'

export type SettingsPanel = boolean | 'security'
export type ConnectionPanel = { account?: Mailbox }

interface AccountProps {
  store: ReturnType<typeof useMailbox>
  web: Pick<ReturnType<typeof useWebmail>, 'connected' | 'remove' | 'disconnect' | 'applyExistingRule'>
  root: RefObject<HTMLElement | null>
  sessionEvents: BroadcastChannel | null
  night: boolean
  settings: SettingsPanel
  setSettings: (panel: SettingsPanel) => void
  connection?: ConnectionPanel
  setConnection: (panel?: ConnectionPanel) => void
  connect: (box: Mailbox) => void
  closeConnection: () => void
  finishConnection: (box: Mailbox) => Promise<void>
  forgetSession: (id: string) => void
  notify: (text: string) => void
  onRelogin: (remaining: Mailbox[], reason: string) => void
}

export function AccountPanels({
  store, web, root, sessionEvents, night, settings, setSettings, connection, setConnection,
  connect, closeConnection, finishConnection, forgetSession, notify, onRelogin,
}: AccountProps) {
  const { box, boxes, edit } = store
  const { id } = box
  const canEditConnection = !!runtime.login?.allowImap && !box.remote?.provider &&
    !(runtime.login.domain && box.email.toLowerCase().endsWith('@' + runtime.login.domain))

  return (
    <>
      {settings && (
        <Settings
          key={box.id}
          applyExistingRule={web.applyExistingRule}
          openSecurity={settings === 'security'}
          managed={!!runtime.login}
          beforeChange={async () => {
            try { await store.settle() }
            catch { throw new Error(tr("请先确认更改已保存，再继续操作。")) }
          }}
          onRename={name => {
            const active = store.get(id) ?? box
            store.replace({ ...active, name, label: name, remote: active.remote && { ...active.remote, name } })
          }}
          onRemoved={() => {
            sessionEvents?.postMessage({ account: id, removed: true })
            setSettings(false)
            forgetSession(id)
            notify(tr("已移除") + " " + box.email + " " + tr("的 Aeris 资料"))
            void store.remove(id)
          }}
          onRelogin={reason => {
            sessionEvents?.postMessage({ account: id })
            if (store.protectDrafts()) onRelogin([], tr("此页面暂存了未保存的草稿，请用原邮箱和密码重新登录。"))
            else void store.remove(id).then(() => onRelogin(boxes.filter(b => b.id !== id), reason))
          }}
          night={night}
          account={box}
          onChange={(next) => edit({ ...box, prefs: next }, true)}
          onClose={() =>
            dismissDialog(
              root.current?.querySelector<HTMLDialogElement>('.aeris-settings[open]') ?? null,
              () => setSettings(false),
            )
          }
          connected={web.connected}
          onConnect={() => {
            dismissDialog(root.current?.querySelector<HTMLDialogElement>('.aeris-settings[open]') ?? null, () => {
              setSettings(false)
              connect(box)
            })
          }}
          canEditConnection={canEditConnection}
          hosted={runtime.hosted}
          onDisconnect={runtime.hosted ? async () => {
            await web.remove()
            setSettings(false)
            notify(tr("已退出") + " " + box.email)
            forgetSession(id)
            sessionEvents?.postMessage({ account: id })
          } : web.disconnect}
          onLogout={async () => {
            await store.settle()
            await request(null, 'logout')
            clearProtectedDrafts()
            sessionEvents?.postMessage({ all: true })
            try { localStorage.removeItem('aeris-current-account') } catch { /* optional */ }
            window.location.replace('/')
          }}
          onRemove={async () => {
            await web.remove()
            setSettings(false)
            notify(tr("已移除本机账户"))
            forgetSession(id)
          }}
        />
      )}
      {connection && (!connection.account || !canEditConnection ? (
        <AddAccount boxes={boxes} beforeLeave={store.settle}
          onClose={() => setConnection(undefined)}
          enter={next => {
            void store.install(next)
            setConnection(undefined)
            notify(tr("邮箱已连接"))
          }} />
      ) : (
        <Connect
          account={connection.account}
          onClose={closeConnection}
          onConnect={async (config, password) => {
            await store.settle()
            await finishConnection(await signIn('update', { config, password }, boxes, connection.account))
          }}
          onVerified={finishConnection}
        />
      ))}
    </>
  )
}
