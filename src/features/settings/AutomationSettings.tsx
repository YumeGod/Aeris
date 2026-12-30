import { t as tr } from '../../locales/i18n.ts'
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Archive, CalendarClock, Check, ChevronRight, Folder, ListFilter, LoaderCircle, Plus, RefreshCw, Tag } from 'lucide-react'
import { Row, type Controls } from './SettingsRow'
import type { MailTopic } from './MailPreferences'
import { Choice } from '../../components/Choice'
import { GlassSelect } from '../../components/GlassSelect'
import { localId } from '../../domain/mail'
import { request } from '../../services/remote'
import { ruleAvailable, ruleMatches, validCursor, type MailRule, type ApplyExistingRule } from '../../services/mailRules'
import { useDeparture } from '../../motion/transitions'
import { motion } from '../../motion/motion'
import type { Mailbox, Preferences } from '../../domain/model'
import './automation.css'

type Props = {
  account: Mailbox
  disabled: boolean
  connected: boolean
  apply: (patch: Partial<Preferences>) => void
  onBusy: (value: boolean) => void
  applyExistingRule: ApplyExistingRule
}

const fields = { get from() { return tr("发件人") }, get to() { return tr("收件人") }, get subject() { return tr("主题") } }
const conditions = Object.keys(fields) as MailRule['field'][]
const explain = (error: unknown) => (error instanceof Error ? error.message : tr("请稍后再试。"))

function actionLabel(account: Mailbox, rule: MailRule) {
  const folder =
    rule.folder === 'archive'
      ? tr("归档")
      : rule.folder && tr("移至「") + account.folders?.find((f) => f.id === rule.folder)?.name + tr("」")
  const tag = rule.tag && tr("添加「") + account.tags.find((t) => t.id === rule.tag)?.name + tr("」")
  return [folder, tag].filter(Boolean).join(' · ')
}

function RuleList({ account, apply, applyExistingRule, onBusy, connected, disabled }: Props) {
  const rules = account.prefs.rules ?? []
  const latest = useRef({ rules, apply })
  useLayoutEffect(() => {
    latest.current = { rules, apply }
  }, [rules, apply])
  const panel = useRef<HTMLDivElement>(null)
  const [draft, edit] = useState<MailRule>()
  const [pending, wait] = useState(false)
  const [error, fail] = useState('')
  const [notice, report] = useState('')
  const [confirm, ask] = useState<'delete' | string[]>()
  const [completed, showProgress] = useState(0)
  const [stopping, setStopping] = useState(false)
  const stop = useRef(false)
  const locked = disabled || pending
  const current = rules.find((rule) => rule.id === draft?.id)
  const valid = !!draft && ruleAvailable(account, draft) && !!draft.contains.trim()
  const changed =
    !!draft &&
    (draft.field !== current?.field ||
      draft.contains !== current?.contains ||
      draft.tag !== current?.tag ||
      draft.folder !== current?.folder ||
      draft.enabled !== current?.enabled)
  const matches = draft?.contains.trim() ? account.messages.filter((message) => ruleMatches(draft, message)) : []
  const folderChoices = [
    { value: '', label: tr("保留在收件箱") },
    { value: 'archive', label: tr("归档") },
    ...(account.folders ?? []).filter((f) => !f.readOnly).map((f) => ({ value: f.id, label: f.name })),
  ]
  const tagChoices = [
    { value: '', label: tr("不添加标签") },
    ...account.tags.map((tag) => ({ value: tag.id, label: tag.name })),
  ]
  if (draft?.folder && !folderChoices.some((f) => f.value === draft.folder))
    folderChoices.push({ value: draft.folder, label: tr("文件夹不可用") })
  if (draft?.tag && !tagChoices.some((t) => t.value === draft.tag))
    tagChoices.push({ value: draft.tag, label: tr("标签不可用") })

  useLayoutEffect(() => {
    if (!panel.current || panel.current.closest('[inert]') || (!draft && !notice && !error)) return
    const target = panel.current.querySelector('p[role=alert], .rule-confirm, .rule-notice') ?? panel.current
    target.scrollIntoView({
      block: 'nearest',
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    })
  }, [draft?.id, error, notice, confirm])
  function change(value?: MailRule) {
    edit(value)
    ask(undefined)
    fail('')
    report('')
  }
  async function run(job: () => Promise<void>) {
    if (locked) return
    wait(true)
    onBusy(true)
    fail('')
    report('')
    try {
      await job()
    } catch (error) {
      fail(explain(error))
    } finally {
      wait(false)
      onBusy(false)
    }
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!draft || !valid || !changed || confirm) return
    void run(async () => {
      const { inboxCursor } = await request<{ inboxCursor?: string }>(account, 'inbox-status')
      if (!validCursor(inboxCursor)) throw Error(tr("未能读取收件箱编号，请先同步邮件。"))
      const next = { ...draft, contains: draft.contains.trim(), cursor: inboxCursor }
      const { rules: updated, apply: commit } = latest.current
      commit({ rules: current ? updated.map((item) => (item.id === next.id ? next : item)) : [...updated, next] })
      change()
      report(next.enabled ? tr("已保存，从下一封新邮件开始应用。") : tr("已保存，规则已暂停。"))
    })
  }
  function commit() {
    if (!current || !confirm || locked) return
    if (confirm === 'delete') {
      apply({ rules: rules.filter((item) => item.id !== current.id) })
      change()
      report(tr("已删除规则，以前整理的邮件保持原样。"))
      return
    }
    void run(async () => {
      stop.current = false
      setStopping(false)
      showProgress(0)
      const { matched, problem } = await applyExistingRule(current.id, confirm, (count) => {
        showProgress(count)
        return !stop.current
      })
      ask(undefined)
      if (problem) fail(problem)
      else {
        change()
        const interrupted = stop.current && matched < confirm.length
        report((interrupted ? tr("已停止，") : '') + tr("已将规则应用到") + " " + matched + " " + tr("封邮件。"))
      }
    })
  }
  return (
    <div className="automation-content" ref={panel}>
      {draft ? (
        <form className="pref-auth-form" onSubmit={save} aria-label={current ? tr("编辑邮件规则") : tr("新建邮件规则")}>
          <Choice<MailRule['field']>
            label={tr("匹配")}
            choices={conditions.map((field) => [field, fields[field]])}
            value={draft.field}
            disabled={locked || !!confirm}
            onSelect={(field) => change({ ...draft, field })}
          />
          <label className="credential rule-keyword">
            <ListFilter size={17} aria-hidden />
            <input
              aria-label={tr("匹配关键词")}
              dir="auto"
              autoComplete="off"
              disabled={locked || !!confirm}
              required
              placeholder={draft.field === 'subject' ? tr("主题中包含的文字") : tr("姓名或邮箱中包含的文字")}
              value={draft.contains}
              maxLength={120}
              onChange={(e) => change({ ...draft, contains: e.target.value })}
            />
          </label>
          <div className="pref-line rule-choice">
            <span>{tr("移至")}</span>
            <GlassSelect
              inline
              label={tr("规则目标文件夹")}
              options={folderChoices}
              value={draft.folder ?? ''}
              disabled={locked || !!confirm}
              onChange={(v) => change({ ...draft, folder: v ? (v as MailRule['folder']) : undefined })}
            />
          </div>
          <div className="pref-line rule-choice">
            <span>{tr("标签")}</span>
            <GlassSelect
              inline
              label={tr("规则目标标签")}
              options={tagChoices}
              value={draft.tag ?? ''}
              disabled={locked || !!confirm}
              onChange={(v) => change({ ...draft, tag: v || undefined })}
            />
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={draft.enabled}
            className="pref-line pref-weather"
            disabled={locked || !!confirm}
            onClick={() => change({ ...draft, enabled: !draft.enabled })}
          >
            <span>{tr("自动处理新邮件")}</span>
            <span className="pref-toggle" aria-hidden />
          </button>
          {confirm ? (
            <div className="rule-confirm">
              {pending && Array.isArray(confirm) ? (
                <>
                  <div
                    className="pref-storage"
                    role="progressbar"
                    aria-label={tr("应用邮件规则")}
                    aria-valuemin={0}
                    aria-valuemax={confirm.length}
                    aria-valuenow={completed}
                  >
                    <span style={{ width: (100 * completed) / confirm.length + '%' }} />
                  </div>
                  <div className="aeris-panel-actions">
                    <span className="rule-notice">
                      {completed} / {confirm.length} {tr("封")}
                    </span>
                    <button
                      type="button"
                      disabled={stopping}
                      onClick={() => {
                        stop.current = true
                        setStopping(true)
                      }}
                    >
                      {stopping ? tr("正在停止…") : tr("停止")}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p>
                    {confirm === 'delete'
                      ? tr("删除这条规则？已整理的邮件不会改变。")
                      : tr("将对") + " " +
                        confirm.length +
                        " " + tr("封已同步的邮件执行「") +
                        actionLabel(account, draft) +
                        tr("」。此操作无法批量撤销。")}
                  </p>
                  <div className="aeris-panel-actions">
                    <button type="button" disabled={locked} onClick={() => ask(undefined)}>
                      {tr("返回")}
                    </button>
                    <button
                      type="button"
                      disabled={locked}
                      className={confirm === 'delete' ? 'panel-danger' : 'panel-primary'}
                      onClick={commit}
                    >
                      {confirm === 'delete' ? tr("确认删除") : tr("确认应用")}
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <>
              {!ruleAvailable(account, draft) ? (
                <p>{tr("选择可用的文件夹或标签，至少保留一项操作。")}</p>
              ) : (
                draft.contains.trim() && (
                  <p aria-live="polite">
                    {tr("已同步的收件箱中有")} {matches.length} {tr("封符合条件。")}{changed ? tr("保存时不会改变已有邮件。") : ''}
                  </p>
                )
              )}
              {current && !changed && valid && !!matches.length && (
                <button
                  type="button"
                  className="pref-expand rule-apply"
                  disabled={locked || !connected}
                  onClick={() => ask(matches.map((m) => m.id))}
                >
                  {tr("应用到当前收件箱")} <ChevronRight size={15} aria-hidden />
                </button>
              )}
              <div className="aeris-panel-actions">
                {current && (
                  <button type="button" className="panel-danger" disabled={locked} onClick={() => ask('delete')}>
                    {tr("删除规则")}
                  </button>
                )}
                <button type="button" onClick={() => change()} disabled={locked}>
                  {current && !changed ? tr("返回") : tr("取消")}
                </button>
                {changed && (
                  <button type="submit" className="panel-primary" disabled={!valid || locked || !connected}>
                    {pending ? <LoaderCircle className="login-busy" aria-hidden /> : <Check aria-hidden />}{tr("保存规则")}
                  </button>
                )}
              </div>
            </>
          )}
        </form>
      ) : (
        <div className="rule-list">
          <p>
            {tr("同步时自动整理新邮件。")}
            {rules.length > 1 ? tr("按顺序采用第一个匹配的移动目标，标签可叠加。") : tr("可按发件人、收件人或主题匹配。")}
          </p>
          {rules.map((rule) => {
            const ok = ruleAvailable(account, rule)
            const Glyph = rule.folder === 'archive' ? Archive : rule.folder ? Folder : Tag
            return (
              <button
                key={rule.id}
                type="button"
                className="pref-expand rule-entry"
                disabled={locked}
                onClick={() => change(rule)}
              >
                <Glyph size={17} aria-hidden />
                <span>
                  <bdi>
                    {fields[rule.field]}{tr("包含「")}{rule.contains}{tr("」")}
                  </bdi>
                  <small>
                    {ok ? (rule.enabled ? '' : tr("已暂停 ·") + " ") + actionLabel(account, rule) : tr("目标不可用 · 请重新选择")}
                  </small>
                </span>
                <ChevronRight size={15} aria-hidden />
              </button>
            )
          })}
          <div className="aeris-panel-actions">
            <button
              type="button"
              className="panel-primary"
              disabled={locked || !connected || rules.length >= 50}
              onClick={() =>
                change({ id: localId(), enabled: true, field: 'from', contains: '', folder: 'archive', cursor: '' })
              }
            >
              <Plus aria-hidden />
              {rules.length >= 50 ? tr("已达 50 条上限") : tr("新建规则")}
            </button>
          </div>
        </div>
      )}
      {!connected && <p>{tr("请先重新连接此邮箱。")}</p>}
      {error && (
        <p role="alert" className="pref-error">
          {error}
        </p>
      )}
      {notice && (
        <p aria-live="polite" className="rule-notice">
          {notice}
        </p>
      )}
    </div>
  )
}

type Vacation = { enabled: boolean; message: string; version: string; blocked: boolean }
function VacationSettings({
  account,
  disabled,
  connected,
  onBusy,
  onSaved,
}: Props & { onSaved: (enabled: boolean) => void }) {
  const [saved, remember] = useState<Vacation>()
  const [enabled, toggle] = useState(false)
  const [message, write] = useState('')
  const [error, fail] = useState('')
  const [pending, wait] = useState(false)
  const [refresh, read] = useState(0)
  const [done, report] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  const locked = disabled || pending
  function reset(value: Vacation) {
    remember(value)
    toggle(value.enabled)
    write(value.message)
    onSaved(value.enabled)
  }
  useEffect(() => {
    if (!connected) return
    const controller = new AbortController()
    const { signal } = controller
    fail('')
    remember(undefined)
    report(false)
    request<Vacation>(account, 'account/vacation', {}, signal)
      .then((result) => {
        if (!signal.aborted) reset(result)
      })
      .catch((err) => {
        if (!signal.aborted) fail(explain(err))
      })
    return () => controller.abort()
  }, [account.id, refresh, connected])
  useLayoutEffect(() => {
    if ((saved || error) && !panel.current?.closest('[inert]'))
      panel.current?.scrollIntoView({
        block: 'nearest',
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      })
  }, [error, saved])
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!saved || locked || !connected) return
    wait(true)
    onBusy(true)
    fail('')
    report(false)
    try {
      const settings = { enabled, message: message.trim(), version: saved.version }
      reset(await request<Vacation>(account, 'account/vacation', { settings }))
      report(true)
    } catch (error) {
      fail(explain(error))
    } finally {
      wait(false)
      onBusy(false)
    }
  }
  return (
    <div className="automation-content" ref={panel}>
      {!connected ? (
        <p>{tr("请先重新连接此邮箱。")}</p>
      ) : saved ? (
        <form className="pref-auth-form" onSubmit={save} aria-label={tr("设置自动回复")}>
          <button
            type="button"
            className="pref-line pref-weather"
            role="switch"
            aria-checked={enabled}
            disabled={locked || (saved.blocked && !enabled)}
            onClick={() => {
              toggle(!enabled)
              report(false)
            }}
          >
            <span>{tr("启用自动回复")}</span>
            <span className="pref-toggle" aria-hidden />
          </button>
          <label className="credential pref-signature-field">
            <textarea
              aria-label={tr("自动回复内容")}
              placeholder={tr("您好，我暂时不在，回来后会尽快回复。")}
              dir="auto"
              value={message}
              rows={4}
              maxLength={1500}
              required={enabled}
              disabled={locked}
              onChange={(e) => {
                write(e.target.value)
                report(false)
              }}
            />
          </label>
          <p>
            {saved.blocked
              ? tr("原邮箱已有冲突的筛选规则。为保留现有设置，暂时无法开启。")
              : tr("关闭网页后仍生效。同一发件人通常每天只收到一次回复，带有邮件列表或自动投递标记的来信会跳过。")}
          </p>
          <div className="aeris-panel-actions">
            {done && (
              <span className="rule-notice" aria-live="polite">
                {tr("已保存")}
              </span>
            )}
            <button
              type="submit"
              className="panel-primary"
              disabled={
                locked ||
                (enabled && (!message.trim() || saved.blocked)) ||
                (enabled === saved.enabled && message.trim() === saved.message)
              }
            >
              {pending ? <LoaderCircle className="login-busy" aria-hidden /> : <Check aria-hidden />}{tr("保存设置")}
            </button>
          </div>
        </form>
      ) : (
        !error && <p>{tr("正在读取服务器设置…")}</p>
      )}
      {error && (
        <>
          <p role="alert" className="pref-error">
            {error}
          </p>
          <div className="aeris-panel-actions">
            <button type="button" disabled={locked} onClick={() => read((n) => n + 1)}>
              <RefreshCw aria-hidden />
              {tr("重新读取")}
            </button>
          </div>
        </>
      )}
    </div>
  )
}

export function AutomationSettings({ controls, ...props }: Props & { controls: Controls<MailTopic> }) {
  const { account } = props
  const { section } = controls
  const [vacation, setVacation] = useState<boolean>()
  const rules = account.prefs.rules ?? []
  const count = rules.filter((rule) => rule.enabled && ruleAvailable(account, rule)).length
  const showRules = useDeparture(section === 'rules' || undefined, account.id, motion.smooth)
  const showVacation = useDeparture(section === 'vacation' || undefined, account.id, motion.smooth)
  return (
    <>
      <Row
        controls={controls}
        icon={ListFilter}
        name="rules"
        label={tr("邮件规则")}
        detail={rules.length ? count + ' / ' + rules.length + " " + tr("已启用") : tr("未设置")}
      >
        {showRules && <RuleList {...props} />}
      </Row>
      {account.remote?.passwordMode && (
        <Row
          controls={controls}
          icon={CalendarClock}
          name="vacation"
          label={tr("自动回复")}
          detail={vacation === undefined ? tr("服务器设置") : vacation ? tr("已开启") : tr("未开启")}
        >
          {showVacation && <VacationSettings {...props} onSaved={setVacation} />}
        </Row>
      )}
    </>
  )
}
