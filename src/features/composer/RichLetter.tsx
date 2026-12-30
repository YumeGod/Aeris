import { GlassToolbar } from '../../components/GlassToolbar'
import { t as tr } from '../../locales/i18n.ts'
import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import {
  Bold, CaseSensitive, ChevronUp, Image as ImageIcon, Italic, Link2, List, ListOrdered,
  RemoveFormatting, Signature, Strikethrough, Underline, Unlink,
} from 'lucide-react'
import { MailDialog } from '../attachments/Attachments'
import { dismissDialog } from '../../components/dialog'
import type { Draft } from '../../domain/model'
import {
  encodeLetter, escapeText, hasSignature, imageMarkup, inlineImage, linkAddress,
  pictureMap, plainMarkup, richTextLimit,
} from './richText'
import { useDisclosure } from '../../motion/transitions'

const getMarks = () => [
  ['bold', tr("加粗"), Bold],
  ['italic', tr("斜体"), Italic],
  ['underline', tr("下划线"), Underline],
  ['strikeThrough', tr("删除线"), Strikethrough],
  ['insertUnorderedList', tr("项目列表"), List],
  ['insertOrderedList', tr("编号列表"), ListOrdered],
] as const

function selected(root: HTMLElement | null) {
  const selection = window.getSelection()
  if (!root || !selection?.rangeCount) return
  const range = selection.getRangeAt(0)
  if (root.contains(range.commonAncestorContainer)) return range
}

function currentLink(range?: Range) {
  const start = range?.startContainer
  const anchor = (start?.nodeType === 1 ? start as Element : start?.parentElement)?.closest('a')
  if (anchor && range && anchor.contains(range.endContainer)) return anchor
}

function FormatMarks({ editor, run }: {
  editor: RefObject<HTMLElement | null>
  run: (command: string) => void
}) {
  const [active, setActive] = useState(0)
  useEffect(() => {
    const update = () => {
      if (!selected(editor.current)) return
      setActive(getMarks().reduce((mask, [cmd], i) => document.queryCommandState(cmd) ? mask | (1 << i) : mask, 0))
    }
    update()
    document.addEventListener('selectionchange', update)
    document.addEventListener('input', update)
    return () => {
      document.removeEventListener('selectionchange', update)
      document.removeEventListener('input', update)
    }
  }, [editor])
  return getMarks().map(([cmd, label, Icon], i) => (
    <button type="button" key={cmd} className="liquid-control" aria-label={label}
      data-tip={label} aria-pressed={!!(active & (1 << i))}
      onClick={() => { run(cmd); setActive(mask => document.queryCommandState(cmd) ? mask | (1 << i) : mask & ~(1 << i)) }}>
      <Icon aria-hidden />
    </button>
  ))
}

function LinkDialog({ initial, finish }: {
  initial: string
  finish: (href?: string | null) => void
}) {
  const [value, setValue] = useState(initial)
  const [checked, setChecked] = useState(false)
  const valid = linkAddress(value)
  const title = initial ? tr("编辑链接") : tr("插入链接")
  function accept(dialog: HTMLDialogElement | null) {
    if (!valid) return setChecked(true)
    dismissDialog(dialog, () => finish(valid))
  }
  return (
    <MailDialog title={title} small close={() => finish()}
      onKeyDown={e => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing || !(e.target instanceof HTMLInputElement)) return
        e.preventDefault()
        if (!e.repeat) accept(e.currentTarget)
      }}>
      <h2 className="am-confirm-heading"><Link2 aria-hidden />{title}</h2>
      <label className="label-field am-url">
        <input aria-label={tr("链接地址")} type="url" inputMode="url" placeholder="https://" autoComplete="off"
          autoCapitalize="off" spellCheck={false} maxLength={2048} enterKeyHint="done"
          value={value} aria-invalid={checked && !valid}
          onChange={e => setValue(e.target.value)} />
      </label>
      <p role="status" className="am-url-help" data-error={checked && !valid}>
        {checked && !valid ? tr("请输入完整的 http 或 https 网址。") : tr("仅支持 http 或 https 网址。")}
      </p>
      <div className="am-confirm-choices">
        {initial && <button type="button" aria-label={tr("移除链接")} data-tip={tr("移除链接")}
          onClick={e => dismissDialog(e.currentTarget.closest('dialog'), () => finish(null))}>
          <Unlink aria-hidden />
        </button>}
        <button type="button" onClick={e => dismissDialog(e.currentTarget.closest('dialog'), () => finish())}>{tr("取消")}</button>
        <button type="button" className="panel-primary" onClick={e => accept(e.currentTarget.closest('dialog'))}>
          {initial ? tr("更新") : tr("插入")}
        </button>
      </div>
    </MailDialog>
  )
}

// Preserve the browser's native editing history, selection and IME session.
// React owns the chrome. Only restoring a different draft rewrites the DOM.
export function useRichLetter(
  draft: Draft, busy: boolean, signature: string | undefined,
  edit: (changes: Partial<Draft>) => void,
  addPicture: (files: FileList) => void,
) {
  const body = useRef<HTMLDivElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const caret = useRef<Range | undefined>(undefined)
  const urls = useRef(new Map<File, string>())
  const previous = useRef<Pick<Draft, 'id' | 'body' | 'html'> | undefined>(undefined)
  const running = useRef(false)
  const [plainFallback, setPlainFallback] = useState(false)
  const [open, setOpen] = useState(false)
  const [link, setLink] = useState<string>()
  const linkSelection = useRef<Range | undefined>(undefined)
  const pendingLink = useRef<{ href?: string | null } | undefined>(undefined)
  const drawer = useDisclosure(open)
  const toolbarId = useId()

  // Make room for the formatting strip as it rises. Follow only the
  // currently visible caret, leaving a manually scrolled draft in place.
  useLayoutEffect(() => {
    const root = body.current
    const area = root?.closest<HTMLElement>('.am-scroll')
    if (!root || !area) return
    let height = area.clientHeight
    const observe = new ResizeObserver(() => {
      const before = height
      height = area.clientHeight
      if (height >= before || !root.isConnected) return
      const range = selected(root)
      if (!range) return
      const end = range.getBoundingClientRect().bottom - area.getBoundingClientRect().top
      if (end > height - 10 && end <= before + 1) {
        area.scrollTop += Math.min(before - height, Math.ceil(end - height + 10))
      }
    })
    observe.observe(area)
    return () => observe.disconnect()
  }, [])

  function pictureUrl(file: File) {
    let url = urls.current.get(file)
    if (!url) {
      url = URL.createObjectURL(file)
      urls.current.set(file, url)
    }
    return url
  }

  useLayoutEffect(() => {
    function remember() {
      const range = selected(body.current)
      if (range) caret.current = range.cloneRange()
    }
    document.addEventListener('selectionchange', remember)
    return () => {
      document.removeEventListener('selectionchange', remember)
      for (const url of urls.current.values()) URL.revokeObjectURL(url)
      urls.current.clear()
      previous.current = undefined
    }
  }, [])

  useLayoutEffect(() => {
    for (const [file, url] of urls.current) {
      if (!draft.files.includes(file)) {
        URL.revokeObjectURL(url)
        urls.current.delete(file)
      }
    }
    const last = previous.current
    if (last?.id === draft.id && last.body === draft.body && last.html === draft.html) return
    const root = body.current!
    let markup: string | undefined
    if (draft.html && draft.html.length <= richTextLimit) {
      // A template is inert, including its image, style and script nodes.
      // Only the rebuilt markup with local attachment URLs reaches the DOM.
      const template = document.createElement('template')
      template.innerHTML = draft.html
      draft.files.filter(inlineImage).forEach(pictureUrl)
      markup = encodeLetter(template.content, pictureMap(draft.files, urls.current, true)).html
    }
    root.innerHTML = markup ?? plainMarkup(draft.body)
    previous.current = { id: draft.id, body: draft.body, html: draft.html }
    const start = document.createRange()
    start.selectNodeContents(root)
    start.collapse(true)
    caret.current = start
    setPlainFallback(false)
  }, [draft.id, draft.body, draft.html, draft.files])

  function restore(range = caret.current) {
    const root = body.current!
    root.focus({ preventScroll: true })
    if (!range || !root.contains(range.commonAncestorContainer)) return
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }

  function save(files = draft.files) {
    const root = body.current!
    const mapping = pictureMap(files, urls.current)
    for (const img of root.querySelectorAll('img')) {
      // Undo must not resurrect a removed file or point it at a neighbour.
      if (!mapping.has(img.getAttribute('src') || '')) img.remove()
    }
    const text = encodeLetter(root, mapping)
    const tooLarge = (text.html?.length ?? 0) > richTextLimit
    setPlainFallback(tooLarge)
    if (tooLarge) text.html = undefined
    const last = previous.current
    if (last?.body === text.body && last.html === text.html && files === draft.files) return
    previous.current = { id: draft.id, ...text }
    edit({ ...text, files })
  }

  // A toolbar command can run while focus is still in the envelope.
  // Use only a range in this draft, falling back to its end if detached.
  function insertionPoint() {
    const root = body.current!
    const range = selected(root) ?? caret.current
    if (range && root.contains(range.commonAncestorContainer)) return range.cloneRange()
    const end = document.createRange()
    end.selectNodeContents(root)
    end.collapse(false)
    return end
  }

  function run(command: string, value?: string, files?: File[]) {
    if (busy || !body.current) return
    restore(insertionPoint())
    // Native editing commands participate in Undo. Some emit a synchronous
    // input event, others emit none. Commit exactly once, including files.
    running.current = true
    try {
      document.execCommand(command, false, value)
    } finally {
      running.current = false
    }
    caret.current = selected(body.current)?.cloneRange()
    save(files)
  }

  function insertImage(files: File[]) {
    const file = files[files.length - 1]
    run('insertHTML', imageMarkup({ src: pictureUrl(file), name: file.name }), files)
  }

  function chooseLink() {
    const range = insertionPoint()
    linkSelection.current = range
    setLink(currentLink(range)?.href || '')
  }

  function finishLink(href?: string | null) {
    pendingLink.current = { href }
    setLink(undefined)
  }

  // Run only after the native dialog has actually unmounted. A frame callback
  // can fire before that React commit, while the editor is still inert.
  useLayoutEffect(() => {
    if (link !== undefined || !pendingLink.current) return
    const { href } = pendingLink.current
    pendingLink.current = undefined
    const range = linkSelection.current
    linkSelection.current = undefined
    if (!range || !body.current?.contains(range.commonAncestorContainer)) return
    if (href === undefined) return restore(range)
    const anchor = currentLink(range)
    if (anchor) range.selectNodeContents(anchor)
    restore(range)
    if (href === null) run('unlink')
    else if (!range.collapsed) run('createLink', href)
    else run('insertHTML', '<a href="' + escapeText(href) + '">' + escapeText(href) + '</a>')
  }, [link])

  function insertSignature() {
    if (!signature || !body.current) return
    const range = document.createRange()
    range.selectNodeContents(body.current)
    range.collapse(false)
    restore(range)
    run('insertText', (draft.body.trim() ? '\n\n' : '') + signature.trim())
  }

  const signed = signature?.trim() && hasSignature(draft.body, signature)
  return {
    body, save, insertImage, plainFallback,
    editor: (
      <div className="am-measure" onMouseDown={e => {
        if (e.target !== e.currentTarget || busy) return
        e.preventDefault()
        const end = document.createRange()
        end.selectNodeContents(body.current!)
        end.collapse(false)
        restore(end)
      }}>
        <div ref={body} className="am-body" role="textbox" aria-label={tr("正文")} aria-multiline="true"
          aria-readonly={busy} contentEditable={!busy} spellCheck
          aria-placeholder={tr("写下正文…")} data-empty={!draft.body}
          onInput={() => { if (!running.current && !busy) save() }}
          onKeyDown={e => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              if (!e.repeat && !busy) chooseLink()
            }
          }}
          onPaste={e => {
            // File pastes use the same size checks as the attachment picker.
            if (e.clipboardData.files.length) return
            e.preventDefault()
            const text = e.clipboardData.getData('text/plain')
            if (text) run('insertText', text)
          }}
          onDrop={e => {
            if (e.dataTransfer.types.includes('Files')) return
            e.preventDefault()
            const text = e.dataTransfer.getData('text/plain')
            if (text) run('insertText', text)
          }}
        />
        {link !== undefined && <LinkDialog initial={link} finish={finishLink} />}
      </div>
    ),
    insertTools: (
      <>
        <button type="button" className="ico liquid-control" disabled={busy} aria-label={tr("插入图片")} data-tip={tr("插入图片")}
          onMouseDown={e => e.preventDefault()} onClick={() => picker.current?.click()}><ImageIcon aria-hidden /></button>
        <input type="file" aria-label={tr("选择正文图片")} hidden ref={picker} disabled={busy}
          accept="image/png,image/jpeg,image/gif,image/webp" onChange={e => {
            if (e.target.files?.length) addPicture(e.target.files)
            e.target.value = ''
          }} />
        <button type="button" className="ico liquid-control" disabled={busy} aria-label={tr("插入链接")} data-tip={tr("插入链接")}
          aria-keyshortcuts="Meta+K Control+K" aria-haspopup="dialog"
          onMouseDown={e => e.preventDefault()} onClick={chooseLink}><Link2 aria-hidden /></button>
      </>
    ),
    toggle: (
      <button type="button" className="ico am-format-toggle liquid-control" disabled={busy}
        aria-label={tr("文字格式")} data-tip={tr("文字格式")} aria-controls={toolbarId} aria-expanded={open}
        onMouseDown={e => e.preventDefault()} onClick={() => setOpen(!open)}>
        <CaseSensitive aria-hidden /><ChevronUp aria-hidden />
      </button>
    ),
    toolbar: (
      <div className="am-format-drawer" ref={drawer} data-open={open} inert={!open || busy}
        id={toolbarId} aria-hidden={!open}>
        <div>
          <GlassToolbar kind="format" role="group" aria-label={tr("正文格式")} onMouseDown={e => e.preventDefault()}>
            <FormatMarks editor={body} run={run} />
            <button type="button" className="liquid-control" aria-label={tr("清除格式")} data-tip={tr("清除格式")}
              onClick={() => run('removeFormat')}><RemoveFormatting aria-hidden /></button>
            {signature?.trim() && <button type="button" className="liquid-control" disabled={!!signed}
              aria-label={tr("插入签名")} data-tip={signed ? tr("已包含签名") : tr("插入签名")}
              onClick={insertSignature}>
              <Signature aria-hidden />
            </button>}
          </GlassToolbar>
        </div>
      </div>
    ),
  }
}
