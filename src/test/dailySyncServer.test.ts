// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { SqliteD1, closeTestDatabases } from './helpers/d1'
import { createMcpProfileSessionCookie, mcpProfileRepository } from '../../functions/_lib/mcpAgentAccess'
import { onRequestPost as moveAgentTarget } from '../../functions/api/mcp/daily-target'
import { onRequestGet as upgradeSocket, onRequestPost as publishEvent } from '../../functions/api/sync/daily-events'

const origin = 'https://rivolo.example'
const key = 'fixture-key-for-daily-sync'
const request = (path: string, body: object, headers: HeadersInit = {}) => new Request(origin + path, {
  method: 'POST',
  headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Requested-With': 'XmlHttpRequest', ...headers },
  body: JSON.stringify(body),
})
const context = (req: Request, env: unknown) => ({ request: req, env }) as never
afterEach(() => { closeTestDatabases(); vi.unstubAllGlobals() })

// Pages and the real D1 SQL own authorization for an existing profile's
// transition, including when the client repeats a successful request.
it('keeps the Agent profile and rejects a folder outside its existing notebook', async () => {
  const env = {
    MCP_DB: new SqliteD1() as unknown as D1Database,
    MCP_PROVIDER_TOKEN_ENCRYPTION_KEY: key,
    MCP_PROFILE_SESSION_ENCRYPTION_KEY: key,
    DROPBOX_CLIENT_ID: 'fixture-id',
  }
  const repo = mcpProfileRepository(env)
  const profile = await repo.createOrUpdate({
    provider: 'dropbox', providerAccountId: 'alice', target: { path: '/inbox.md' }, timeZone: 'UTC', refreshToken: 'fixture-refresh',
  })
  const cookie = (await createMcpProfileSessionCookie(new Request(origin), env, profile.profileId)).split(';')[0]
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input)
    if (url.pathname === '/oauth2/token') return Response.json({ access_token: 'access-token', expires_in: 1000 })
    const { path } = JSON.parse(String(init?.body))
    if (path === '/inbox.rivolo-daily/.rivolo-migrated') return Response.json({ '.tag': 'file' })
    return Response.json({ id: path, '.tag': 'folder', path_lower: path === 'id:target' ? '/inbox.rivolo-daily' : '/other.rivolo-daily' })
  })
  const move = (folder: string, authorized = true) => moveAgentTarget(context(request('/api/mcp/daily-target',
    { provider: 'dropbox', folder }, authorized ? { Cookie: cookie } : {}), env))
  expect((await move('id:target', false)).status).toBe(403)
  expect((await move('id:unrelated')).status).toBe(409)
  expect((await move('id:target')).status).toBe(200)
  expect((await move('id:target')).status).toBe(200)
  expect(await repo.getMetadata(profile.profileId)).toMatchObject({ profileId: profile.profileId, dailyFolderId: 'id:target' })
  expect(await repo.decryptCredential(profile.profileId)).toBe('fixture-refresh')
})

// Pages routes own provider scoping and metadata verification before a Worker
// room can be joined or notified. Provider and Durable Object I/O are routed.
it('keeps relay tickets scoped to a provider and rejects an out-of-folder file', async () => {
  const env = {
    DROPBOX_TOKEN_ENCRYPTION_KEY: key,
    GOOGLE_TOKEN_ENCRYPTION_KEY: key,
    ONEDRIVE_EVENTS: { idFromName: (id: string) => id, get: () => ({
      fetch: async () => new Response(null, { status: 204 }),
    }) },
  }
  vi.stubGlobal('fetch', async (_input: string | URL, init?: RequestInit) => {
    const { path } = JSON.parse(String(init?.body))
    if (path === 'id:folder') return Response.json({ id: path, '.tag': 'folder', path_lower: '/inbox.rivolo-daily' })
    return Response.json({ id: path, '.tag': 'file', path_lower: '/other/2026/11/2026-11-18.md', rev: 'rev' })
  })
  const post = (body: object) => publishEvent(context(request('/api/sync/daily-events',
    { provider: 'dropbox', folder: 'id:folder', sender: 'browser', ...body }, { Authorization: 'Bearer provider-token' }), env))
  expect((await post({ action: 'publish', item: 'id:other' })).status).toBe(403)
  const subscription = await post({ action: 'subscribe' })
  expect(subscription.status).toBe(200)
  const { ticket } = await subscription.json() as { ticket: string }
  const join = (provider: string) => upgradeSocket(context(new Request(
    `${origin}/api/sync/daily-events?provider=${provider}&ticket=${encodeURIComponent(ticket)}`,
    { headers: { Origin: origin, Upgrade: 'websocket' } },
  ), env))
  expect((await join('dropbox')).status).toBe(204)
  expect((await join('google-drive')).status).toBe(401)
})

it('treats Google Drive trash and Dropbox not_found as hashed per-day absence, distinguishes invalid membership, forces contradicted deletions, and forwards Retry-After', async () => {
  const published: object[] = []
  const env = {
    DROPBOX_TOKEN_ENCRYPTION_KEY: key,
    GOOGLE_TOKEN_ENCRYPTION_KEY: key,
    ONEDRIVE_EVENTS: {
      idFromName: (id: string) => id,
      get: () => ({
        fetch: async (_url: string, init?: RequestInit) => {
          if (init?.body) published.push(JSON.parse(String(init.body)))
          return new Response(null, { status: 204 })
        },
      }),
    },
  }
  const post = (provider: 'dropbox' | 'google-drive', body: object) => publishEvent(context(request(
    '/api/sync/daily-events',
    { provider, folder: provider === 'dropbox' ? 'id:folder' : 'drive-folder', sender: 'browser', ...body },
    { Authorization: 'Bearer provider-token' },
  ), env))

  // Google Drive: HTTP 200 with trashed:true publishes hashed per-day absence, not 403.
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const url = String(input)
    if (url.includes('/files/drive-folder')) {
      return Response.json({ id: 'drive-folder', name: 'Rivolo', mimeType: 'application/vnd.google-apps.folder', appProperties: { rivoloDailySource: 'src' } })
    }
    if (url.includes('/files/trashed-day')) {
      return Response.json({ id: 'trashed-day', name: '2026-10-01.md', mimeType: 'text/markdown', parents: ['drive-folder'], headRevisionId: 'r1', trashed: true, appProperties: { rivoloNotebook: 'drive-folder', rivoloDay: '2026-10-01' } })
    }
    if (url.includes('/files/outside-day')) {
      return Response.json({ id: 'outside-day', name: '2026-10-01.md', mimeType: 'text/markdown', parents: ['other-folder'], headRevisionId: 'r1', trashed: false, appProperties: { rivoloNotebook: 'other-folder', rivoloDay: '2026-10-01' } })
    }
    if (url.includes('/files/restored-day')) {
      return Response.json({ id: 'restored-day', name: '2026-10-01.md', mimeType: 'text/markdown', parents: ['drive-folder'], headRevisionId: 'r1', trashed: false, appProperties: { rivoloNotebook: 'drive-folder', rivoloDay: '2026-10-01' } })
    }
    if (url.includes('/files/rate-limited')) {
      return new Response(null, { status: 429, headers: { 'Retry-After': '42' } })
    }
    return new Response(null, { status: 404 })
  })

  expect((await post('google-drive', { action: 'publish', dayId: '2026-10-01', item: 'trashed-day', revision: 'del-1', deleted: true })).status).toBe(204)
  expect(published.at(-1)).toMatchObject({ type: 'day-changed', dayId: '2026-10-01', sender: 'browser' })
  expect((published.at(-1) as { item?: string }).item).toBeUndefined()
  expect((published.at(-1) as { revision: string }).revision).toMatch(/^missing:[a-f0-9]{64}$/)

  // Cached publisher omitting dayId on trashed Drive file emits hashed inventory-invalidated (never raw item).
  expect((await post('google-drive', { action: 'publish', item: 'trashed-day', revision: 'r1' })).status).toBe(204)
  expect(published.at(-1)).toMatchObject({ type: 'inventory-invalidated', sender: '' })
  expect((published.at(-1) as { revision: string }).revision).toMatch(/^missing:[a-f0-9]{64}$/)
  expect((published.at(-1) as { revision: string }).revision).not.toContain('trashed-day')

  // Active file outside notebook is still rejected with 403.
  expect((await post('google-drive', { action: 'publish', dayId: '2026-10-01', item: 'outside-day', revision: 'r1' })).status).toBe(403)

  // Contradicted delayed deletion on a live restored file forces reconciliation to all subscribers including sender.
  expect((await post('google-drive', { action: 'publish', dayId: '2026-10-01', item: 'restored-day', revision: 'r1', deleted: true })).status).toBe(204)
  expect(published.at(-1)).toEqual({ type: 'day-changed', dayId: '2026-10-01', item: 'restored-day', revision: 'r1', sender: '', force: true })

  // Retry-After header is forwarded to the client.
  const limited = await post('google-drive', { action: 'publish', dayId: '2026-10-01', item: 'rate-limited', revision: 'r1' })
  expect(limited.status).toBe(429)
  expect(limited.headers.get('Retry-After')).toBe('42')

  // Dropbox: 409 path/not_found on verified day path emits hashed per-day absence.
  vi.stubGlobal('fetch', async (_input: string | URL, init?: RequestInit) => {
    const { path } = JSON.parse(String(init?.body))
    if (path === 'id:folder') return Response.json({ id: 'id:folder', '.tag': 'folder', path_lower: '/inbox.rivolo-daily' })
    return Response.json({ error_summary: 'path/not_found/...' }, { status: 409 })
  })
  expect((await post('dropbox', { action: 'publish', dayId: '2026-10-01', item: 'id:gone', revision: 'del-2', deleted: true })).status).toBe(204)
  expect(published.at(-1)).toMatchObject({ type: 'day-changed', dayId: '2026-10-01', sender: 'browser' })
  expect((published.at(-1) as { item?: string }).item).toBeUndefined()
  expect((published.at(-1) as { revision: string }).revision).toMatch(/^missing:[a-f0-9]{64}$/)
})
