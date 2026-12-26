// File indices are meaningful only inside the authenticated account's
// current snapshot. They are never persisted, nor are they object keys.
export function restoreVaultFiles(vault, account, version, data) {
  if (!Array.isArray(data?.drafts) || data.drafts.length > 500) return data
  let pool
  let size
  const invalid = () => Object.assign(new Error('Invalid file reference'), {
    status: 400, code: 'INVALID', publicMessage: '草稿或壁纸文件无效，请重新选择。',
  })
  function resolve(file) {
    if (!file || typeof file !== 'object' || !Object.hasOwn(file, 'reuse')) return file
    if (Object.keys(file).length !== 1 || !Number.isSafeInteger(file.reuse) || file.reuse < 0) throw invalid()
    if (!pool) {
      const prior = vault.read(account)
      if (prior.version !== version) throw Object.assign(new Error('Snapshot changed'), {
        status: 409, code: 'CONFLICT', publicMessage: '账户内容已更新，请重试。',
      })
      if (!prior.data) throw invalid()
      pool = [prior.data.prefs.wallpaper, ...prior.data.drafts.flatMap(d => d.files)]
      size = Buffer.byteLength(JSON.stringify(data))
    }
    const value = pool[file.reuse]
    if (!value) throw invalid()
    // Bound expansion *before* copying or validating the reconstructed
    // message. Repeating a tiny reference must not allocate unbounded data.
    size += value.base64.length + Buffer.byteLength(JSON.stringify({ ...value, base64: '' }))
      - Buffer.byteLength(JSON.stringify(file))
    if (size > 36 * 1024 ** 2) throw Object.assign(new Error('Snapshot too large'), {
      status: 413, code: 'TOO_LARGE', publicMessage: '账户资料已超过 36 MiB，请先清理草稿附件。',
    })
    return value
  }
  return {
    ...data,
    ...(data.prefs?.wallpaper && { prefs: { ...data.prefs, wallpaper: resolve(data.prefs.wallpaper) } }),
    drafts: data.drafts.map(draft => Array.isArray(draft?.files) && draft.files.length <= 100
      ? { ...draft, files: draft.files.map(resolve) } : draft),
  }
}
