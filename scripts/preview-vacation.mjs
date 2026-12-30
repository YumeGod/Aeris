// Disposable mailcow fixture. Only this process holds the simulated scripts.
export function previewVacation() {
  const scripts = new Map()
  let next = 1
  return async (url, options) => {
    const endpoint = decodeURIComponent(new URL(url).pathname).slice('/api/v1/'.length)
    if (endpoint.startsWith('get/active-user-sieve/')) return Response.json({})
    if (endpoint.startsWith('get/filters/')) {
      const email = endpoint.slice('get/filters/'.length)
      return Response.json([...scripts.values()].filter((item) => item.username === email))
    }
    const body = JSON.parse(options.body)
    let item
    if (endpoint === 'add/filter') item = { ...body, id: next++ }
    if (endpoint === 'edit/filter' && scripts.has(body.items[0]))
      item = { ...scripts.get(body.items[0]), ...body.attr }
    if (!item) return Response.json({}, { status: 400 })
    scripts.set(item.id, item)
    return Response.json([{ type: 'success', msg: ['mailbox_modified', item.username] }])
  }
}
