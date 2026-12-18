import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import assert from 'node:assert/strict'

const { outputFiles } = await build({ entryPoints: ['workers/onedrive-events/index.ts'], bundle: true, write: false, format: 'esm', platform: 'browser' })
const runtime = new Miniflare({ workers: [
  { name: 'pages', modules: true, compatibilityDate: '2026-06-21', script: `export default { fetch(request, env) {
    const room = env.ONEDRIVE_EVENTS.get(env.ONEDRIVE_EVENTS.idFromName(request.headers.get('X-Room')));
    return room.fetch(new Request('https://channel' + new URL(request.url).pathname, request));
  } }`, durableObjects: { ONEDRIVE_EVENTS: { className: 'OneDriveEvents', scriptName: 'events' } } },
  { name: 'events', modules: true, script: outputFiles[0].text, compatibilityDate: '2026-06-21',
    durableObjects: { ONEDRIVE_EVENTS: { className: 'OneDriveEvents', useSQLite: true } } },
] })
const sockets = []
try {
  const rooms = await runtime.getDurableObjectNamespace('ONEDRIVE_EVENTS', 'events')
  const room = rooms.get(rooms.idFromName('runtime-notebook'))
  const other = rooms.get(rooms.idFromName('other-notebook'))
  const connect = async (name, sender) => {
    const response = await runtime.dispatchFetch('http://pages/connect', { headers: { Upgrade: 'websocket', 'X-Sender': sender, 'X-Room': name } })
    assert.equal(response.status, 101)
    const socket = response.webSocket
    const messages = []
    socket.addEventListener('message', (event) => messages.push(JSON.parse(event.data)))
    socket.accept()
    sockets.push(socket)
    return { socket, messages }
  }
  const writer = await connect('runtime-notebook', 'writer')
  const reader = await connect('runtime-notebook', 'reader')
  const isolated = await connect('other-notebook', 'reader')
  const publishEvent = (payload) => room.fetch('https://channel/publish', { method: 'POST', body: JSON.stringify(payload) })
  const publish = (item) => publishEvent({
    type: 'day-changed', dayId: item === 'a' ? '2026-10-01' : '2026-10-02', item, revision: 'opaque-etag', sender: 'writer',
  })
  await publish('a'); await publish('b'); await publish('a')
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(writer.messages.filter((event) => event.type === 'day-changed').length, 0)
  assert.equal(reader.messages.filter((event) => event.type === 'day-changed').length, 2)
  assert.equal(isolated.messages.filter((event) => event.type === 'day-changed').length, 0)
  assert.equal(reader.messages[0].type, 'ready')

  // Upload -> delete -> restore at original revision -> delete again (with duplicates & same revision on another day).
  const beforeSeq = reader.messages.length
  await publishEvent({ type: 'day-changed', dayId: '2026-10-01', revision: 'missing:hash-1', sender: 'writer' })
  await publishEvent({ type: 'day-changed', dayId: '2026-10-01', revision: 'missing:hash-1', sender: 'writer' })
  await publishEvent({ type: 'day-changed', dayId: '2026-10-01', item: 'a', revision: 'opaque-etag', sender: 'writer' })
  await publishEvent({ type: 'day-changed', dayId: '2026-10-01', item: 'a', revision: 'opaque-etag', sender: 'writer' })
  await publishEvent({ type: 'day-changed', dayId: '2026-10-01', revision: 'missing:hash-2', sender: 'writer' })
  await publishEvent({ type: 'day-changed', dayId: '2026-10-03', item: 'c', revision: 'opaque-etag', sender: 'writer' })
  await new Promise((resolve) => setTimeout(resolve, 100))
  const seq = reader.messages.slice(beforeSeq)
  assert.deepEqual(seq.map((e) => [e.dayId, e.item ?? null, e.revision]), [
    ['2026-10-01', null, 'missing:hash-1'],
    ['2026-10-01', 'a', 'opaque-etag'],
    ['2026-10-01', null, 'missing:hash-2'],
    ['2026-10-03', 'c', 'opaque-etag'],
  ])

  // Delayed deletion after restoration: Worker remembers rev A on 2026-10-04;
  // deleting device publishes later after another device restored rev A, so the
  // contradicted publish forces a reconciliation broadcast to the deleter too.
  await publishEvent({ type: 'day-changed', dayId: '2026-10-04', item: 'd', revision: 'rev-a', sender: 'writer' })
  const writerBeforeContradiction = writer.messages.length
  await publishEvent({ type: 'day-changed', dayId: '2026-10-04', item: 'd', revision: 'rev-a', sender: '', force: true })
  await new Promise((resolve) => setTimeout(resolve, 100))
  const reconciled = writer.messages.slice(writerBeforeContradiction)
  assert.equal(reconciled.length, 1)
  assert.deepEqual(reconciled[0], { type: 'day-changed', dayId: '2026-10-04', item: 'd', revision: 'rev-a', sender: '' })
  assert.equal('force' in reconciled[0], false)

  // inventory-invalidated clears per-day latest:* history so a subsequent
  // restore at the previous revision broadcasts again.
  const readerBeforeInv = reader.messages.length
  await publishEvent({ type: 'inventory-invalidated', revision: 'inv-1', sender: 'writer' })
  await publishEvent({ type: 'day-changed', dayId: '2026-10-04', item: 'd', revision: 'rev-a', sender: 'writer' })
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.deepEqual(reader.messages.slice(readerBeforeInv).map((e) => e.type), ['inventory-invalidated', 'day-changed'])

  // Legacy single-file changed event deduplication remains intact.
  const legacyBefore = reader.messages.length
  await publishEvent({ type: 'changed', revision: '/drives/d/items/file:v1', sender: 'writer' })
  await publishEvent({ type: 'changed', revision: '/drives/d/items/file:v1', sender: 'writer' })
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(reader.messages.slice(legacyBefore).length, 1)

  const registry = rooms.get(rooms.idFromName('migration-registry'))
  const request = (action, body) => registry.fetch(`https://channel/migration/${action}`, { method: 'POST', body: JSON.stringify(body) })
  const claim = await (await request('claim', { destination: '/drives/d/items/f' })).json()
  assert.equal((await request('claim', { destination: '/drives/d/items/other' })).status, 409)
  assert.equal((await request('complete', { ...claim, generation: claim.generation - 1 })).status, 409)
  assert.equal((await request('complete', claim)).status, 200)
  assert.equal((await (await registry.fetch('https://channel/migration/lookup')).json()).status, 'complete')
  assert.equal((await other.fetch('https://channel/health')).status, 204)
  console.log('Cloudflare local runtime: external Worker binding, folder isolation, ready, delete/restore/contradiction dedupe, inventory invalidation, legacy events and migration leases passed.')
} finally {
  for (const socket of sockets) socket.close()
  await runtime.dispose()
}
