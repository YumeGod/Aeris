export type Theme = 'light' | 'dark' | 'system'
export type Provider = 'google' | 'microsoft'
export interface MailProfile {
  provider?: Provider
  passwordMode?: 'mailbox' | 'unavailable'
  email: string
  name: string
  imapHost: string
  imapPort: number
  smtpHost: string
  smtpPort: number
}
export interface ConnectionConfig extends MailProfile {
  password: string
}
export type CustomFolderId = `custom-${string}`
export type Folder = 'inbox' | 'sent' | 'archive' | 'trash' | 'junk' | CustomFolderId
export type ByFolder<T> = Partial<Record<Folder, T>>
export interface MailFolder {
  id: CustomFolderId
  name: string
  leaf?: string
  readOnly?: boolean
  hasChildren?: boolean
}
export type View = Folder | 'drafts' | 'starred' | `tag:${string}`
export interface Contact {
  id: string
  name: string
  email: string
  note?: string
}
export interface LetterTemplate {
  id: string
  name: string
  subject: string
  body: string
  html?: string
}
export interface Reminder {
  id: string
  messageId: string
  internetId?: string
  subject: string
  from: string
  at: number
}
export interface Preferences {
  syncDrafts?: boolean
  undoSeconds?: number
  templates?: LetterTemplate[]
  reminders?: Reminder[]
  rules?: import('../services/mailRules').MailRule[]
  signature?: string
  signatureReplies?: boolean
  notifications?: 'off' | 'inbox' | 'desktop'
  notificationPreview?: boolean
  readingFormat?: 'html' | 'plain'
  externalImages?: boolean
  theme: Theme
  fontSize: number // pixels, 14 to 22
  density: 'comfortable' | 'compact'
  rain: boolean
  background: 'glow' | 'aurora' | 'mist' | 'dusk' | 'plain' | 'wallpaper'
  wallpaper?: File
  glassVersion: 2
  transparency: number
  blur: number
  waveStrength: number
  highlightStrength: number
}
export const defaultBackground = 'dusk'
export const defaultPreferences: Preferences = {
  theme: 'system',
  fontSize: 16,
  density: 'comfortable',
  rain: true,
  background: defaultBackground,
  glassVersion: 2,
  transparency: 80,
  blur: 20,
  waveStrength: 30,
  highlightStrength: 50,
}

export type LegacyPreferences = Omit<Preferences, 'glassVersion' | 'waveStrength' | 'highlightStrength'> & {
  glassVersion?: undefined
}

// The old ranges now occupy 0–80 and 20–100. Convert once, on read,
// without writing back until the next user change.
export function restorePreferences(prefs: Preferences | LegacyPreferences): Preferences {
  if (prefs.glassVersion === 2) return prefs
  return {
    ...prefs,
    glassVersion: 2,
    transparency: Math.round(prefs.transparency * 8) / 10,
    blur: Math.round(200 + prefs.blur * 8) / 10,
    waveStrength: defaultPreferences.waveStrength,
    highlightStrength: defaultPreferences.highlightStrength,
  }
}

export interface Message {
  loaded?: boolean
  partial?: string // explanation for a body-only preview
  searchOnly?: boolean // outside the current synced window
  hasFiles?: boolean
  internetId?: string
  references?: string[]
  replyTo?: string
  localSent?: boolean
  id: string
  threadId: string
  from: string // display name
  email: string // sender address
  to: string // recipient addresses
  cc?: string
  bcc?: string
  html?: string
  hasRemoteImages?: boolean
  subject: string
  body: string // paragraphs separated by newlines
  date: number // timestamp, ms
  avatar: number
  folder: Folder
  previousFolder?: Exclude<Folder, 'trash'>
  unread: boolean
  starred: boolean
  tags: string[] // tag ids
  files: File[]
}
export interface Draft {
  imap?: { state: 'queued' | 'synced' | 'conflict' | 'uncertain'; remoteId?: string; scope?: string }
  // List-only IMAP envelopes are never written to the vault.
  envelopeOnly?: boolean
  hasFiles?: boolean
  html?: string
  inReplyTo?: string
  id: string
  mode: 'new' | 'reply' | 'replyAll' | 'forward'
  threadId?: string
  originalId?: string
  to: string
  cc?: string
  bcc?: string
  subject: string
  body: string
  files: File[]
  date: number
}
export interface Tag {
  id: string
  name: string
  color: string
}
export interface Mailbox {
  contacts?: Contact[]
  folders?: MailFolder[]
  skippedFolders?: string[]
  // UID windows and counts live with the mail cache, never in the account profile.
  history?: ByFolder<string>
  windows?: ByFolder<{ generation: string; ranges: [first: number, last: number][] }>
  unreadCounts?: ByFolder<number>
  remote?: MailProfile
  lastSync?: number
  hasMore?: boolean
  syncLimit?: number
  id: string
  name: string // owner name
  label: string // e.g. 个人
  email: string
  prefs: Preferences
  tags: Tag[]
  messages: Message[]
  drafts: Draft[]
}
