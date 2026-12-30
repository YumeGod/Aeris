import { t as tr } from '../i18n.ts'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Clipboard,
  Inbox,
  LoaderCircle,
  Search,
  X,
} from 'lucide-react'
import { Icon } from '../Controls'
import { PasswordEye } from '../PasswordEye'
import { dismissDialog, useDialog } from '../dialog'
import { adminCall, type useResource, type Operation, type Section, type UserFilter } from './api'

export type Action = {
  op: Operation
  title: string
  detail: string
  submit: string
  danger?: boolean
  domain?: string
  data?: Record<string, unknown>
  quota?: number
  success: string
}
export type PageProps = {
  config: ReturnType<typeof useResource<'config'>>
  revision: number
  filter: UserFilter
  go: (section: Section, filter?: UserFilter) => void
  ask: (action: Action) => void
  refresh: () => void
}

export function Pending({ state, retry }: { state: { problem?: string }; retry: () => void }) {
  return (
    <div className="adm-empty" data-loading={!state.problem} role={state.problem ? 'alert' : 'status'}>
      {state.problem ? (
        <>
          <CircleAlert />
          {state.problem}
          <button onClick={retry} data-adm-lens="">
            {tr("重试")}
          </button>
        </>
      ) : (
        <>
          <LoaderCircle className="login-busy" />
          {tr("正在读取…")}
        </>
      )}
    </div>
  )
}
export function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="adm-empty" role="status">
      <Inbox />
      {children}
    </div>
  )
}
export function SearchField({ label, value, set }: { label: string; value: string; set: (v: string) => void }) {
  const field = useRef<HTMLInputElement>(null)
  return (
    <div className="adm-search" data-adm-lens="field" onClick={() => field.current?.focus()}>
      <Search aria-hidden size={17} />
      <input
        type="text"
        ref={field}
        aria-label={label}
        placeholder={label}
        maxLength={128}
        value={value}
        onChange={(e) => set(e.currentTarget.value)}
        autoComplete="off"
        spellCheck={false}
      />
      {value && <Icon label={tr("清空搜索")} icon={X} onClick={() => set('')} />}
    </div>
  )
}
export function Tabs<T extends string>({
  label,
  value,
  options,
  set,
}: {
  label: string
  value: T
  options: Record<T, string>
  set: (v: T) => void
}) {
  return (
    <div role="group" aria-label={label} data-adm-flow="horizontal" className="adm-tabs">
      {(Object.keys(options) as T[]).map((key) => (
        <button key={key} aria-pressed={key === value} onClick={() => set(key)}>
          {options[key]}
        </button>
      ))}
    </div>
  )
}
export const limit = 20
export function Pages({ total, page, set }: { total: number; page: number; set: (p: number) => void }) {
  const anchor = useRef<HTMLDivElement>(null)
  const last = Math.ceil(total / limit)
  useEffect(() => {
    if (last && page > last) set(last)
  }, [last, page, set])
  if (!total) return null
  function move(p: number) {
    set(p)
    anchor.current?.closest('[data-adm-scroll]')?.scrollTo({ top: 0 })
  }
  return (
    <div className="adm-pages" ref={anchor}>
      <span>{tr("共")} {total.toLocaleString()} {tr("条")}</span>
      {last > 1 && (
        <>
          <Icon label={tr("上一页")} icon={ChevronLeft} disabled={page === 1} onClick={() => move(page - 1)} />
          <span>
            {page} / {last}
          </span>
          <Icon label={tr("下一页")} icon={ChevronRight} disabled={page >= last} onClick={() => move(page + 1)} />
        </>
      )}
    </div>
  )
}

function Field({
  label,
  name,
  help,
  min,
  max,
  value,
  suffix,
  optional,
  secret,
}: {
  label: string
  name: string
  help?: string
  min?: number
  max: number
  value?: number
  suffix?: string
  optional?: boolean
  secret?: boolean
}) {
  const [shown, show] = useState(false)
  return (
    <div className="adm-control">
      <label htmlFor={'admin-' + name}>{label}</label>
      <div className="label-field">
        <input
          id={'admin-' + name}
          type={secret && !shown ? 'password' : 'text'}
          required={!optional}
          autoComplete={secret ? 'new-password' : 'off'}
          inputMode={min ? 'numeric' : undefined}
          spellCheck={false}
          name={name}
          placeholder={help}
          maxLength={min ? 9 : max}
          autoCapitalize="none"
          minLength={secret ? 12 : undefined}
          defaultValue={value}
        />
        {suffix && <bdi>{suffix}</bdi>}
        {secret && <PasswordEye label={label} visible={shown} onToggle={() => show(!shown)} />}
      </div>
    </div>
  )
}

export function ActionDialog({
  action,
  close,
  done,
}: {
  action: Action
  close: () => void
  done: (message: string) => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [code, setCode] = useState('')
  const [copied, setCopied] = useState(false)
  const { op, danger } = action
  const newBox = op === 'mailbox-create'
  const changePassword = newBox || op === 'mailbox-reset'
  const needQuota = newBox || op === 'mailbox-quota'
  useDialog(ref)
  function cancel() {
    if (!busy) dismissDialog(ref.current, close)
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (code || busy || ref.current?.dataset.closing) return
    const fields = new FormData(e.currentTarget)
    const value = (key: string) => String(fields.get(key) ?? '')
    const body = { ...action.data }
    function count(key: string, max: number, label: string) {
      const s = value(key).trim(),
        v = Number(s)
      if (!/^\d+$/.test(s) || v < 1 || v > max) throw Error(label + tr("应为 1 到") + " " + max + " " + tr("之间的整数。"))
      return v
    }
    setProblem('')
    try {
      if (newBox) {
        body.email = value('local').trim() + '@' + action.domain
        body.name = value('name').trim()
      }
      if (needQuota) body.quotaMiB = count('quotaMiB', 1048576, tr("配额"))
      if (changePassword) {
        if (value('password') !== value('check')) throw Error(tr("两次输入的密码不一致。"))
        body.password = value('password')
      }
      if (op === 'registration-review' && value('message').trim()) body.message = value('message').trim()
      if (op === 'invite-create') {
        body.days = count('days', 365, tr("天数"))
        body.maxUses = count('maxUses', 1000, tr("次数"))
        if (value('email').trim()) body.email = value('email').trim()
      }
      setBusy(true)
      const result = await adminCall(op, body)
      if (!result.ok) throw Error(tr("操作未确认，请刷新后核对。"))
      if (result.code) {
        setCode(result.code)
        done('')
      } else
        dismissDialog(ref.current, () => {
          done(action.success)
          close()
        })
    } catch (err) {
      setProblem((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      setProblem('')
    } catch {
      setProblem(tr("无法自动复制，请选中上方邀请码复制。"))
    }
  }
  const title = code ? action.data?.approve ? tr('申请已通过') : tr("邀请码已生成") : action.title
  return (
    <dialog
      ref={ref}
      className="aeris-panel liquid-surface adm-dialog"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        if (!code) cancel()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !code) cancel()
      }}
    >
      <form onSubmit={save} aria-busy={busy} method="post">
        <header className="aeris-panel-head">
          <div>
            <h2>{title}</h2>
          </div>
          {!code && <Icon label={tr("关闭")} icon={X} onClick={cancel} disabled={busy} />}
        </header>
        {code ? (
          <div className="adm-result" role="status">
            <p>
              {action.data?.approve
                ? tr('申请人可凭查询码注册。若需手动邀请，可将下方备用码交给 {email} 的申请人。两种方式共用一次资格，7 天内有效。', { email: action.detail })
                : tr("请通过可信渠道交给受邀人。")}
              {tr("完整邀请码只显示这一次。")}
            </p>
            <code>{code}</code>
          </div>
        ) : (
          <>
            <p>{action.detail}</p>
            <fieldset disabled={busy}>
              {newBox && (
                <>
                  <Field name="local" label={tr("邮箱账号")} suffix={'@' + action.domain} max={64} help={tr("用户名")} />
                  <Field name="name" label={tr("显示名称")} max={80} optional help={tr("选填")} />
                </>
              )}
              {needQuota && (
                <Field
                  name="quotaMiB"
                  label={tr("邮箱配额")}
                  value={action.quota || undefined}
                  max={1048576}
                  min={1}
                  suffix="MiB"
                />
              )}
              {changePassword && (
                <>
                  <Field name="password" label={tr("新密码")} max={256} secret help={tr("至少 12 个字符")} />
                  <Field name="check" label={tr("确认密码")} max={256} secret help={tr("再次输入密码")} />
                </>
              )}
              {op === 'registration-review' && <Field name="message" label={tr('给申请人的留言')}
                optional max={240} help={tr('选填，申请人查询进度时可见')} />}
              {op === 'invite-create' && (
                <>
                  <Field name="days" label={tr("有效期")} value={7} max={365} min={1} suffix={tr("天")} />
                  <Field name="maxUses" label={tr("使用上限")} value={1} max={1000} min={1} suffix={tr("次")} />
                  <Field name="email" label={tr("限定邮箱")} max={254} optional help={tr("选填，完整域名邮箱地址")} />
                </>
              )}
            </fieldset>
          </>
        )}
        {problem && <p role="alert">{problem}</p>}
        <footer className="aeris-panel-actions">
          {code ? (
            <>
              <button type="button" onClick={cancel}>
                {tr("完成")}
              </button>
              <button type="button" autoFocus className="panel-primary" onClick={copy}>
                {copied ? <Check /> : <Clipboard />}
                {copied ? tr("已复制") : tr("复制邀请码")}
              </button>
            </>
          ) : (
            <>
              <button type="button" disabled={busy} onClick={cancel}>
                {tr("取消")}
              </button>
              <button type="submit" disabled={busy} className={danger ? 'panel-danger' : 'panel-primary'}>
                {busy ? (
                  <>
                    <LoaderCircle className="login-busy" />
                    {tr("正在处理…")}
                  </>
                ) : (
                  action.submit
                )}
              </button>
            </>
          )}
        </footer>
      </form>
    </dialog>
  )
}
