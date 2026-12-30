export type DocumentKind = 'docx' | 'xlsx' | 'pptx' | 'zip'
export type DocumentPreview = { truncated: boolean } & (
  | { kind: 'docx'; paragraphs: string[] }
  | { kind: 'xlsx'; sheets: { name: string; rows: string[][] }[] }
  | { kind: 'pptx'; slides: string[][] }
  | { kind: 'zip'; entries: { name: string; size: number; directory: boolean }[] }
)

const formats = new Map<string, DocumentKind>([
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'],
  ['application/zip', 'zip'],
  ['application/x-zip-compressed', 'zip'],
])

// Some gateways relabel Office attachments as ZIP or octet-stream. Treat
// metadata only as a hint. The archive reader verifies the actual parts.
export function documentKind(file: Pick<File, 'name' | 'type'>): DocumentKind | undefined {
  const ext = file.name.trim().split('.').pop()?.toLowerCase()
  if (ext === 'docx' || ext === 'xlsx' || ext === 'pptx' || ext === 'zip') return ext
  return formats.get(file.type.split(';', 1)[0].trim().toLowerCase())
}

export async function readDocument(file: File, signal?: AbortSignal): Promise<DocumentPreview> {
  signal?.throwIfAborted()
  const kind = documentKind(file)
  if (!kind) throw Error('unsupported')
  if (file.size > 32 * 1024 * 1024) throw Error('limit')
  const { readArchive } = await import('./documentArchive.ts')
  signal?.throwIfAborted()
  return readArchive(file, kind, signal)
}
