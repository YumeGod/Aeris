import { GlassToolbar } from '../../components/GlassToolbar'
import { t as tr, serverText } from '../../locales/i18n.ts'
import { useLayoutEffect, useMemo, useRef } from 'react'
import {
  Archive,
  ArchiveRestore,
  ChevronLeft,
  ChevronDown,
  ChevronUp,
  Ellipsis,
  Reply,
  ReplyAll,
  Inbox,
  Forward,
  RefreshCw,
  Star,
  Trash2,
  Undo2,
} from 'lucide-react'
import { Conversation, ConversationToggle, MessageBody, useThreadState } from './Conversation'
import { conversation } from './conversations'
import { Icon } from '../../components/Controls'
import { restoreFolder } from '../../domain/mail'
import { replyAllRecipients } from '../../domain/delivery'
import { MessageHeader } from './MessageHeader'
import type { Mailbox, Message, Folder } from '../../domain/model'
import '../mailbox/remoteMail.css'

interface BodyState {
  loading?: boolean
  loadError?: string
  onRetry?: () => void
  retryLabel?: string
}

function PendingBody({ loading, loadError, onRetry, retryLabel = tr("重新加载") }: BodyState) {
  if (loadError && !loading) {
    return (
      <div className="remote-fetch remote-fetch-failed">
        <div role="alert">
          <strong>{tr("正文加载失败")}</strong>
          <p>{loadError}</p>
        </div>
        {onRetry && (
          <button type="button" className="liquid-control" onClick={onRetry}>
            <RefreshCw size={15} aria-hidden />
            {retryLabel}
          </button>
        )}
      </div>
    )
  }
  return (
    <div className="remote-fetch remote-fetching" role="status">
      <span className="sr-mail">{tr("正在加载邮件正文…")}</span>
      <i aria-hidden />
      <i aria-hidden />
      <i aria-hidden />
    </div>
  )
}

interface ReaderProps extends BodyState {
  box: Mailbox
  message: Message
  more: (button: HTMLElement) => void
  back: () => void
  star: () => void
  move: (to: Folder) => void
  onDeleteForever: () => void
  reply: () => void
  replyAll: () => void
  onMailto: (address: string) => void
  forwarding: () => void
  moreOpen: boolean
  step: (n: number) => void
  hasPrev: boolean
  hasNext: boolean
  scrollToReply: boolean
  resume: boolean
}
export function Reader({
  box,
  message: m,
  more,
  back,
  star,
  move,
  onDeleteForever,
  reply,
  replyAll,
  onMailto,
  forwarding,
  moreOpen,
  step,
  hasPrev,
  hasNext,
  scrollToReply,
  resume,
  loading,
  loadError,
  onRetry,
  retryLabel,
}: ReaderProps) {
  const body = useRef<HTMLElement>(null)
  const archived = m.folder === 'archive',
    junk = m.folder === 'junk',
    deleted = m.folder === 'trash',
    own = m.email.toLowerCase() === box.email.toLowerCase()
  const pending = m.loaded === false
  const thread = useMemo(() => conversation(box.messages, m), [box.messages, m])
  const lastReply = scrollToReply && thread.filter(item =>
    item.id !== m.id && item.folder === 'sent' && item.loaded !== false).at(-1)
  const history = useThreadState(thread, m, lastReply || undefined)
  const all = replyAllRecipients(m, box.email)
  const name = own ? m.to || m.cc || '' : m.from || m.email
  const replyLabel = resume ? tr("继续回复") : tr("回复")
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = scrollToReply ? body.current.scrollHeight : 0
  }, [m.id, scrollToReply])
  return (
    <>
      <div className="header">
        <Icon label={tr("返回列表")} className="back liquid-control" icon={ChevronLeft} onClick={back} />
        {thread.length > 1 && <ConversationToggle history={history} count={thread.length} body={body} />}
        <GlassToolbar kind="reader">
          {deleted ? (
            <>
              <Icon label={tr("恢复邮件")} icon={Undo2} onClick={() => move(restoreFolder(box, m))} />
              <Icon label={tr("永久删除")} className="trash-action" icon={Trash2} onClick={onDeleteForever} />
            </>
          ) : (
            <>
              <Icon
                label={m.starred ? tr("取消星标") : tr("加星标")}
                className={m.starred ? 'golden' : ''}
                icon={Star}
                onClick={star}
                aria-pressed={m.starred}
              />
              {junk ? <Icon label={tr("不是垃圾邮件")} icon={Inbox} onClick={() => move(restoreFolder(box, m))} /> : (archived || !own) && (
                <Icon
                  label={archived ? tr("取消归档") : tr("归档邮件")}
                  icon={archived ? ArchiveRestore : Archive}
                  onClick={() => move(archived ? 'inbox' : 'archive')}
                />
              )}
              <Icon label={tr("移至回收站")} className="trash-action" icon={Trash2} onClick={() => move('trash')} />
              <Icon
                label={tr("更多操作")}
                aria-expanded={moreOpen}
                icon={Ellipsis}
                onClick={(e) => more(e.currentTarget)}
              />
            </>
          )}
        </GlassToolbar>
      </div>
      <article className="reading" ref={body} tabIndex={0} aria-label={tr("阅读邮件")}>
        <div className="paper-body" key={m.id}>
          <h1 className="remote-subject" title={m.subject}>
            {m.subject || tr("（无主题）")}
          </h1>
          <Conversation msg={m} messages={thread} box={box} onMailto={onMailto} history={history}>
            <section className="letter" data-current="true">
              <MessageHeader msg={m} box={box} markCurrent={history.anyOpen} />
              {pending ? <PendingBody loading={loading} loadError={loadError} onRetry={onRetry} retryLabel={retryLabel} />
                : <MessageBody msg={m} box={box} onMailto={onMailto} />}
            </section>
          </Conversation>
        </div>
      </article>
      <div className="bottom">
        <GlassToolbar kind="reply">
          <button
            type="button"
            className="reply-action"
            disabled={pending}
            onClick={reply}
            aria-label={`${replyLabel} ${name}`.trim()}
          >
            <Reply />
            <span className="respond" key={m.id}>
              {replyLabel}<span className="reply-name"> {name}</span>
            </span>
          </button>
          {all.cc && <>
            <span className="divider" aria-hidden />
            <button type="button" className="forward-action" disabled={pending}
              aria-label={tr("全部回复")} data-tip={tr("全部回复")} onClick={replyAll}>
              <ReplyAll /><span>{tr("全部回复")}</span>
            </button>
          </>}
          <span className="divider" aria-hidden />
          <button
            type="button"
            className="forward-action"
            disabled={pending || !!m.partial}
            aria-label={m.partial ? tr("仅预览正文，请在原邮箱转发") : tr("转发")}
            data-tip={serverText(m.partial || '') || tr("转发")}
            onClick={forwarding}
          >
            <Forward />
            <span>{tr("转发")}</span>
          </button>
        </GlassToolbar>
        <GlassToolbar kind="move">
          <Icon
            className="prev"
            icon={ChevronUp}
            disabled={!hasPrev}
            label={tr("上一封")}
            onClick={() => step(-1)}
          />
          <Icon
            className="next"
            icon={ChevronDown}
            disabled={!hasNext}
            label={tr("下一封")}
            onClick={() => step(1)}
          />
        </GlassToolbar>
      </div>
    </>
  )
}
