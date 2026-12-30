import { once } from 'node:events'
import { mkdtemp, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { mock } from 'node:test'
import { parentPort, workerData } from 'node:worker_threads'
import '../../scripts/pdf-assets.mjs'
import { buildPreview, createPreviewServer } from '../../scripts/preview.mjs'

await buildPreview(workerData)
parentPort.postMessage('ready')

for (;;) {
  const [{ fixedTime }] = await once(parentPort, 'message')
  const dir = await mkdtemp(join(workerData, 'mail-'))
  await symlink(join(workerData, 'dist'), join(dir, 'dist'), 'junction')
  // Keep relative dates identical across captures without pausing timers.
  if (fixedTime) mock.timers.enable({ apis: ['Date'], now: fixedTime })
  const server = await createPreviewServer(dir)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  parentPort.postMessage('http://127.0.0.1:' + server.address().port)
  await once(parentPort, 'message')
  await new Promise(resolve => server.close(resolve))
  if (fixedTime) mock.timers.reset()
  parentPort.postMessage('closed')
}
