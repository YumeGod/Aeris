import { useMemo } from 'react'
import { t as tr } from '../../locales/i18n.ts'
import type { Draft, Mailbox } from '../../domain/model.ts'
import { runtime, vaultUsage } from '../../services/persistence.ts'
import { inlineImage } from './richText.ts'

export function useDraftCapacity(account: Mailbox, draft: Draft, plainFallback: boolean) {
  // Recalculate on attachment changes and large pastes, never on every
  // keystroke. The save path checks the exact encoded size again.
  const usage = useMemo(
    () => runtime.hosted ? vaultUsage(account, draft) : undefined,
    [account.id, account.drafts.length, account.prefs.wallpaper, draft.files, draft.body.length >> 14, (draft.html?.length ?? 0) >> 14],
  )
  const outOfSpace = usage && usage.bytes > usage.limit
  const warning = usage && usage.bytes >= usage.limit * 0.8
    ? outOfSpace ? tr("草稿和壁纸等资料已超出 36 MiB，无法保存，请移除部分附件。")
      : tr("账户资料已用") + " " + (usage.bytes / 1024 ** 2).toFixed(1) + " " + tr("/ 36 MiB，建议清理不再需要的草稿。")
    : plainFallback ? tr("格式内容过长，当前将以纯文本保存和发送，图片仍保留为附件。") : ''
  return { warning, outOfSpace }
}

type AttachmentBatch = { files: File[] } | { error: string }

// Validate the entire batch before changing either the attachment list or the rich editor.
export function prepareAttachments(account: Mailbox, draft: Draft, files: FileList, inline: boolean): AttachmentBatch {
  if (inline && (files.length !== 1 || !inlineImage(files[0]))) {
    return { error: tr("正文图片支持 PNG、JPEG、GIF 或 WebP。") }
  }
  const next = [...draft.files, ...files]
  if (next.length > 100 || next.reduce((sum, file) => sum + file.size, 0) > 20 * 1024 ** 2) {
    return { error: tr("未添加这批文件。每封邮件最多可添加 100 个附件，总大小不超过 20 MB。") }
  }
  if (runtime.hosted) {
    const { bytes, limit } = vaultUsage(account, { ...draft, files: next })
    // Leave room for the rest of the message and a few label changes.
    if (bytes > limit - 32 * 1024) {
      return { error: tr("未添加这批文件。账户资料空间不足，请移除部分附件或清理其他草稿。") }
    }
  }
  return { files: next }
}
