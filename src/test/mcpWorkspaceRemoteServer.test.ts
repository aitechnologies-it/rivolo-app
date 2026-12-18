// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { McpConnectionRepository } from '../../functions/_lib/mcpConnections'
import { McpPersonalTokenRepository } from '../../functions/_lib/mcpPersonalTokens'
import { roomName } from '../../functions/_lib/oneDriveNotebook'
import { ProviderProfileRepository } from '../../functions/_lib/providerProfiles'
import {
  authenticateRemoteMcpBearer,
  handleRemoteMcpRequest,
  type RemoteMcpDependencies,
  type RemoteMcpEnv,
} from '../../mcp/remoteServer'
import { encodeNotebookDay } from '../lib/notebookDays'
import { closeTestDatabases, SqliteD1 } from './helpers/d1'
import { createGraphFixture } from './oneDriveGraphFixture'

const ENCRYPTION_SECRET = 'remote-workspace-secret'
const RESOURCE = 'https://mcp.aitlab.it/mcp'

const createEnv = (
  db: SqliteD1,
  publishedRooms: Array<{ room: string; body: unknown }> = [],
): RemoteMcpEnv => ({
  MCP_DB: db as unknown as D1Database,
  MCP_PROVIDER_TOKEN_ENCRYPTION_KEY: ENCRYPTION_SECRET,
  DROPBOX_CLIENT_ID: 'dropbox-client',
  GOOGLE_CLIENT_ID: 'google-client',
  GOOGLE_CLIENT_SECRET: 'google-secret',
  ONEDRIVE_CLIENT_ID: 'onedrive-client',
  ONEDRIVE_CLIENT_SECRET: 'onedrive-secret',
  MCP_RESOURCE_URL: RESOURCE,
  ONEDRIVE_EVENTS: {
    idFromName: (name: string) => name as unknown as DurableObjectId,
    get: (id: DurableObjectId) => ({
      fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
        const bodyText = typeof init?.body === 'string' ? init.body : ''
        publishedRooms.push({
          room: String(id),
          body: bodyText ? JSON.parse(bodyText) : null,
        })
        return new Response(null, { status: 204 })
      },
    }),
  } as unknown as DurableObjectNamespace,
})

const mcpCall = async (
  env: RemoteMcpEnv,
  token: string,
  method: string,
  params: Record<string, unknown> | undefined,
  providerFetch: typeof fetch,
  overrides: Partial<RemoteMcpDependencies> = {},
) => {
  const response = await handleRemoteMcpRequest(
    new Request(RESOURCE, {
      method: 'POST',
      headers: {
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        'MCP-Protocol-Version': '2025-06-18',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method,
        ...(params ? { params } : {}),
      }),
    }),
    env,
    {
      fetch: providerFetch,
      refreshDropbox: async () => ({ access_token: 'dbx-access', expires_in: 3600 }),
      refreshGoogle: async () => ({ access_token: 'g-access', expires_in: 3600 }),
      refreshOneDrive: async () => ({
        access_token: 'ms-access',
        expires_in: 3600,
        refresh_token: 'ms-refresh-next',
      }),
      ...overrides,
    },
  )
  const body = (await response.json()) as {
    result?: {
      isError?: boolean
      content?: Array<{ type: string; text: string }>
      tools?: Array<{ name: string; inputSchema?: { required?: string[] } }>
      instructions?: string
    }
    error?: { code: number; message: string }
  }
  return { status: response.status, body }
}

const parseToolJson = (result: Awaited<ReturnType<typeof mcpCall>>['body']['result']) => {
  const text = result?.content?.[0]?.text
  if (!text) throw new Error('Expected tool text content')
  return JSON.parse(text) as Record<string, unknown>
}

// Wraps createGraphFixture so two independent OneDrive folders (on distinct drives
// or folders) can be served simultaneously through one fetch router.
const createNamespacedGraph = (driveId: string, rootId: string) => {
  const graph = createGraphFixture()
  const folder = `/drives/${driveId}/items/${rootId}`
  const rewriteIn = (value: string) =>
    value
      .replaceAll(`/drives/${driveId}/items/${rootId}`, '/drives/drive/items/notebook')
      .replaceAll(`/drives/${driveId}`, '/drives/drive')
      .replaceAll(`https://download-${driveId}.test/`, 'https://download.test/')
      .replaceAll(`https://upload-${driveId}.test/`, 'https://upload.test/')
  const rewriteOut = (text: string) =>
    text
      .replaceAll('"driveId":"drive"', `"driveId":"${driveId}"`)
      .replaceAll('"id":"notebook"', `"id":"${rootId}"`)
      .replaceAll('https://download.test/', `https://download-${driveId}.test/`)
      .replaceAll('https://upload.test/', `https://upload-${driveId}.test/`)
  return {
    folder,
    graph,
    matches: (url: string) =>
      url.includes(`/drives/${driveId}`) ||
      url.startsWith(`https://download-${driveId}.test/`) ||
      url.startsWith(`https://upload-${driveId}.test/`),
    handle: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = rewriteIn(input instanceof Request ? input.url : String(input))
      const body =
        typeof init?.body === 'string' ? rewriteIn(init.body) : init?.body
      const response = await graph.fetch(url, { ...init, body })
      const contentType = response.headers.get('Content-Type') ?? ''
      if (contentType.includes('application/json')) {
        return new Response(rewriteOut(await response.text()), {
          status: response.status,
          headers: response.headers,
        })
      }
      return response
    },
  }
}

afterEach(() => {
  vi.useRealTimers()
  closeTestDatabases()
})

describe('Remote MCP two-workspace routing', () => {
  it('routes reads, same-date pagination, partial outages, timezone writes, and safe replay across mixed providers', async () => {
    const db = new SqliteD1()
    const published: Array<{ room: string; body: unknown }> = []
    const env = createEnv(db, published)
    const profiles = new ProviderProfileRepository(env.MCP_DB, ENCRYPTION_SECRET)
    const connections = new McpConnectionRepository(env.MCP_DB, ENCRYPTION_SECRET)
    const tokens = new McpPersonalTokenRepository(env.MCP_DB)

    const teamGraph = createNamespacedGraph('team-drive', 'team-root')
    teamGraph.graph.addDay(
      '2026-10-05',
      encodeNotebookDay({
        dayId: '2026-10-05',
        humanTitle: 'Oct 5, 2026',
        contentMd: '- [ ] Ship release #roadmap @alice',
      }),
    )

    const personalProfile = await profiles.createOrUpdate({
      provider: 'dropbox',
      providerAccountId: 'dbid:p',
      providerEmail: 'me@personal.test',
      target: { path: '/personal.md' },
      timeZone: 'America/Los_Angeles',
      refreshToken: 'dbx-refresh',
    })
    const teamProfile = await profiles.createOrUpdate({
      provider: 'onedrive',
      providerAccountId: 'ms-team',
      providerEmail: 'me@aitechnologies.it',
      providerName: 'Diego',
      target: { folder: teamGraph.folder, folderName: 'AIT Notes' },
      timeZone: 'Pacific/Kiritimati',
      refreshToken: 'ms-refresh',
    })
    const conn = await connections.createConnection([
      { role: 'personal', profileId: personalProfile.profileId },
      { role: 'team', profileId: teamProfile.profileId },
    ])
    const { token } = await tokens.createForConnection(conn.connectionId, 'Combined')

    let dropboxContent = [
      '<!-- day:2026-10-05 -->',
      'Oct 5, 2026',
      '-----------',
      '',
      '- [ ] Buy milk #errands @self',
      '',
      '<!-- day:2026-10-04 -->',
      'Oct 4, 2026',
      '-----------',
      '',
      'Personal journal #roadmap',
    ].join('\n')
    let dropboxUploads = 0
    let teamUnavailable = false

    const providerFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.hostname === 'content.dropboxapi.com' && url.pathname === '/2/files/download') {
        const meta = {
          '.tag': 'file',
          path_display: '/personal.md',
          rev: `rev-${dropboxUploads}`,
          size: Buffer.byteLength(dropboxContent, 'utf8'),
          server_modified: '2026-10-05T10:00:00Z',
        }
        return new Response(dropboxContent, {
          status: 200,
          headers: { 'Dropbox-API-Result': JSON.stringify(meta) },
        })
      }
      if (url.hostname === 'content.dropboxapi.com' && url.pathname === '/2/files/upload') {
        dropboxUploads += 1
        dropboxContent = await new Request(input, init).text()
        return Response.json({
          '.tag': 'file',
          path_display: '/personal.md',
          rev: `rev-${dropboxUploads}`,
          size: Buffer.byteLength(dropboxContent, 'utf8'),
          server_modified: '2026-10-05T10:00:00Z',
        })
      }
      if (teamUnavailable) return new Response('Service Unavailable', { status: 503 })
      return teamGraph.handle(input, init)
    })

    // 1. initialize describes both notebooks and asks to confirm before writing to shared Team.
    const init = await mcpCall(
      env,
      token,
      'initialize',
      { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
      providerFetch,
    )
    expect(init.status).toBe(200)
    expect(init.body.result?.instructions).toContain('Personal')
    expect(init.body.result?.instructions).toContain('Team')
    expect(init.body.result?.instructions).toContain('list_workspaces')

    // 2. list_workspaces returns both notebooks without credentials.
    const listedWorkspaces = await mcpCall(
      env,
      token,
      'tools/call',
      { name: 'list_workspaces', arguments: {} },
      providerFetch,
    )
    const wsPayload = parseToolJson(listedWorkspaces.body.result)
    expect(wsPayload).toEqual({
      workspaces: [
        {
          workspace: 'personal',
          label: 'Personal',
          provider: 'dropbox',
          account: 'me@personal.test',
          target: '/personal.md',
          time_zone: 'America/Los_Angeles',
          format: 'single-file',
        },
        {
          workspace: 'team',
          label: 'Team',
          provider: 'onedrive',
          account: 'me@aitechnologies.it',
          target: 'AIT Notes',
          time_zone: 'Pacific/Kiritimati',
          format: 'daily',
        },
      ],
    })
    expect(JSON.stringify(wsPayload)).not.toContain('refresh')

    // 3. list_days keeps BOTH entries for 2026-10-05 and paginates deterministically with limit: 1.
    const page1 = parseToolJson(
      (await mcpCall(env, token, 'tools/call', { name: 'list_days', arguments: { limit: 1 } }, providerFetch))
        .body.result,
    ) as { days: Array<{ workspace: string; day_id: string }>; has_more: boolean; next_cursor: { before_day_id: string; before_workspace: string } }
    expect(page1.days).toMatchObject([{ workspace: 'personal', day_id: '2026-10-05' }])
    expect(page1.has_more).toBe(true)
    expect(page1.next_cursor).toEqual({ before_day_id: '2026-10-05', before_workspace: 'personal' })

    const page2 = parseToolJson(
      (
        await mcpCall(
          env,
          token,
          'tools/call',
          { name: 'list_days', arguments: { limit: 1, ...page1.next_cursor } },
          providerFetch,
        )
      ).body.result,
    ) as { days: Array<{ workspace: string; day_id: string }>; next_cursor: { before_day_id: string; before_workspace: string } }
    expect(page2.days).toMatchObject([{ workspace: 'team', day_id: '2026-10-05' }])

    const page3 = parseToolJson(
      (
        await mcpCall(
          env,
          token,
          'tools/call',
          { name: 'list_days', arguments: { limit: 1, ...page2.next_cursor } },
          providerFetch,
        )
      ).body.result,
    ) as { days: Array<{ workspace: string; day_id: string }>; has_more: boolean }
    expect(page3.days).toMatchObject([{ workspace: 'personal', day_id: '2026-10-04' }])
    expect(page3.has_more).toBe(false)

    // 4. search_notes, list_open_todos, list_tags label both workspaces cleanly.
    const todos = parseToolJson(
      (await mcpCall(env, token, 'tools/call', { name: 'list_open_todos', arguments: { workspace: 'all' } }, providerFetch))
        .body.result,
    ) as { todos: Array<{ workspace: string; workspace_label: string; day_id: string; text: string }> }
    expect(todos.todos.map((t) => [t.workspace, t.workspace_label, t.day_id])).toEqual([
      ['personal', 'Personal', '2026-10-05'],
      ['team', 'Team', '2026-10-05'],
    ])

    const tags = parseToolJson(
      (await mcpCall(env, token, 'tools/call', { name: 'list_tags', arguments: { workspace: 'all' } }, providerFetch))
        .body.result,
    ) as { tags: Array<{ token: string; count: number; workspaces: string[] }> }
    expect(tags.tags.find((t) => t.token === '#roadmap')).toMatchObject({
      count: 2,
      workspaces: ['personal', 'team'],
    })

    // 5. Partial provider outage during a combined read returns Personal and names Team as unavailable.
    teamUnavailable = true
    const partial = parseToolJson(
      (
        await mcpCall(
          env,
          token,
          'tools/call',
          { name: 'search_notes', arguments: { workspace: 'all', query: 'milk' } },
          providerFetch,
        )
      ).body.result,
    ) as {
      count: number
      results: Array<{ workspace: string }>
      unavailable_workspaces: Array<{ workspace: string; label: string }>
    }
    expect(partial.count).toBe(1)
    expect(partial.results[0].workspace).toBe('personal')
    expect(partial.unavailable_workspaces).toMatchObject([{ workspace: 'team', label: 'Team' }])
    teamUnavailable = false

    // 6. Omitted workspace on get_day / add_to_day / add_to_today is rejected BEFORE contacting a provider.
    ;(providerFetch as ReturnType<typeof vi.fn>).mockClear()
    const missingGetDay = await mcpCall(
      env,
      token,
      'tools/call',
      { name: 'get_day', arguments: { day_id: '2026-10-05' } },
      providerFetch,
    )
    expect(missingGetDay.body.result?.isError).toBe(true)
    const missingWrite = await mcpCall(
      env,
      token,
      'tools/call',
      { name: 'add_to_day', arguments: { day_id: '2026-10-05', content_md: 'Oops', operation_id: 'op-missing-1' } },
      providerFetch,
    )
    expect(missingWrite.body.result?.isError).toBe(true)
    expect(providerFetch).not.toHaveBeenCalled()

    // 7. add_to_today uses the SELECTED profile's time zone!
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T12:30:00.000Z'))
    const personalToday = parseToolJson(
      (
        await mcpCall(
          env,
          token,
          'tools/call',
          {
            name: 'add_to_today',
            arguments: { workspace: 'personal', content_md: 'LA note', operation_id: 'shared-op-id-1' },
          },
          providerFetch,
        )
      ).body.result,
    )
    expect(personalToday).toMatchObject({
      workspace: 'personal',
      workspace_label: 'Personal',
      day_id: '2026-01-01',
      time_zone: 'America/Los_Angeles',
    })
    expect(dropboxUploads).toBe(1)

    // Replay same operation_id on Personal returns cached result without uploading again.
    const personalReplay = parseToolJson(
      (
        await mcpCall(
          env,
          token,
          'tools/call',
          {
            name: 'add_to_today',
            arguments: { workspace: 'personal', content_md: 'LA note', operation_id: 'shared-op-id-1' },
          },
          providerFetch,
        )
      ).body.result,
    )
    expect(personalReplay).toMatchObject({ workspace: 'personal', operation_id: 'shared-op-id-1' })
    expect(dropboxUploads).toBe(1)

    // Same operation_id on Team writes independently to Team in Pacific/Kiritimati (2026-01-02)
    // and notifies ONLY Team's OneDrive relay room!
    const teamToday = parseToolJson(
      (
        await mcpCall(
          env,
          token,
          'tools/call',
          {
            name: 'add_to_today',
            arguments: { workspace: 'team', content_md: 'Kiritimati team note', operation_id: 'shared-op-id-1' },
          },
          providerFetch,
        )
      ).body.result,
    )
    expect(teamToday).toMatchObject({
      workspace: 'team',
      workspace_label: 'Team',
      day_id: '2026-01-02',
      time_zone: 'Pacific/Kiritimati',
    })
    expect(published).toHaveLength(1)
    expect(published[0].room).toBe(await roomName(`daily:${teamGraph.folder}`))
    expect(published[0].body).toMatchObject({ type: 'day-changed', dayId: '2026-01-02' })
  })

  it('isolates OneDrive notifications, handles concurrent edit retries and deleted-day protection on same-account OneDrive folders', async () => {
    const db = new SqliteD1()
    const published: Array<{ room: string; body: unknown }> = []
    const env = createEnv(db, published)
    const profiles = new ProviderProfileRepository(env.MCP_DB, ENCRYPTION_SECRET)
    const connections = new McpConnectionRepository(env.MCP_DB, ENCRYPTION_SECRET)
    const tokens = new McpPersonalTokenRepository(env.MCP_DB)

    const personalGraph = createNamespacedGraph('personal-drive', 'personal-root')
    const teamGraph = createNamespacedGraph('team-drive', 'team-root')

    personalGraph.graph.addDay(
      '2026-10-05',
      encodeNotebookDay({ dayId: '2026-10-05', humanTitle: 'Oct 5, 2026', contentMd: 'Personal start' }),
    )
    teamGraph.graph.addDay(
      '2026-10-05',
      encodeNotebookDay({ dayId: '2026-10-05', humanTitle: 'Oct 5, 2026', contentMd: 'Team start' }),
    )
    teamGraph.graph.addDay(
      '2026-10-06',
      encodeNotebookDay({ dayId: '2026-10-06', humanTitle: 'Oct 6, 2026', contentMd: 'Will be deleted' }),
    )

    const personalProfile = await profiles.createOrUpdate({
      provider: 'onedrive',
      providerAccountId: 'ms-same',
      providerEmail: 'ada@aitechnologies.it',
      providerName: 'Ada',
      target: { folder: personalGraph.folder, folderName: 'Personal OneDrive' },
      timeZone: 'Europe/Rome',
      refreshToken: 'ms-personal-ref',
    })
    const teamProfile = await profiles.createOrUpdate({
      provider: 'onedrive',
      providerAccountId: 'ms-same',
      providerEmail: 'ada@aitechnologies.it',
      providerName: 'Ada',
      target: { folder: teamGraph.folder, folderName: 'Team OneDrive' },
      timeZone: 'Europe/Rome',
      refreshToken: 'ms-team-ref',
    })
    const conn = await connections.createConnection([
      { role: 'personal', profileId: personalProfile.profileId },
      { role: 'team', profileId: teamProfile.profileId },
    ])
    const { token } = await tokens.createForConnection(conn.connectionId, 'Two OneDrives')

    const router: typeof fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      if (personalGraph.matches(url)) return personalGraph.handle(input, init)
      if (teamGraph.matches(url)) return teamGraph.handle(input, init)
      throw new Error(`Unexpected URL: ${url}`)
    }

    // Concurrent edit conflict on Team retries and preserves coworker's line while notifying ONLY Team's room.
    teamGraph.graph.afterBytes(async () => {
      teamGraph.graph.addDay(
        '2026-10-05',
        encodeNotebookDay({
          dayId: '2026-10-05',
          humanTitle: 'Oct 5, 2026',
          contentMd: 'Team start\nCoworker concurrent line',
        }),
        'v2',
      )
    })

    const teamWrite = await mcpCall(
      env,
      token,
      'tools/call',
      {
        name: 'add_to_day',
        arguments: {
          workspace: 'team',
          day_id: '2026-10-05',
          content_md: 'Agent appended line',
          operation_id: 'op-concurrent-1',
        },
      },
      router,
    )
    expect(teamWrite.body.result?.isError).toBeUndefined()
    expect(parseToolJson(teamWrite.body.result)).toMatchObject({
      workspace: 'team',
      conflictRetries: 1,
    })
    expect(teamGraph.graph.texts.get('file-2026-10-05')).toContain('Coworker concurrent line')
    expect(teamGraph.graph.texts.get('file-2026-10-05')).toContain('Agent appended line')
    expect(personalGraph.graph.texts.get('file-2026-10-05')).toContain('Personal start')
    expect(published).toHaveLength(1)
    expect(published[0].room).toBe(await roomName(`daily:${teamGraph.folder}`))

    // Deleted-day handling during retry refuses to resurrect the deleted day.
    teamGraph.graph.afterBytes(async () => {
      teamGraph.graph.items.delete('/drives/drive/items/file-2026-10-06')
      teamGraph.graph.texts.delete('file-2026-10-06')
    })
    const deletedWrite = await mcpCall(
      env,
      token,
      'tools/call',
      {
        name: 'add_to_day',
        arguments: {
          workspace: 'team',
          day_id: '2026-10-06',
          content_md: 'Should not resurrect',
          operation_id: 'op-deleted-1',
        },
      },
      router,
    )
    expect(deletedWrite.body.result?.isError).toBe(true)
    expect(deletedWrite.body.result?.content?.[0]?.text).toContain('outcome is unknown')
    expect(teamGraph.graph.texts.get('file-2026-10-06')).toBeUndefined()

    // Removing Team immediately blocks Team calls while Personal calls still succeed.
    await connections.revokeMember(conn.connectionId, 'team')
    const teamBlocked = await mcpCall(
      env,
      token,
      'tools/call',
      { name: 'get_day', arguments: { workspace: 'team', day_id: '2026-10-05' } },
      router,
    )
    expect(teamBlocked.body.result?.isError).toBe(true)
    expect(teamBlocked.body.result?.content?.[0]?.text).toContain('not enabled')

    const personalOk = await mcpCall(
      env,
      token,
      'tools/call',
      { name: 'get_day', arguments: { workspace: 'personal', day_id: '2026-10-05' } },
      router,
    )
    expect(personalOk.body.result?.isError).toBeUndefined()
    expect(parseToolJson(personalOk.body.result)).toMatchObject({
      workspace: 'personal',
      found: true,
    })
  })

  it('S4: combined list_days paginates cleanly across 80-file loader truncation and all-empty scanned batches', async () => {
    const db = new SqliteD1()
    const env = createEnv(db)
    const profiles = new ProviderProfileRepository(env.MCP_DB, ENCRYPTION_SECRET)
    const connections = new McpConnectionRepository(env.MCP_DB, ENCRYPTION_SECRET)
    const tokens = new McpPersonalTokenRepository(env.MCP_DB)

    const personalFull = createNamespacedGraph('p-drive', 'p-root')
    const teamFull = createNamespacedGraph('t-drive', 't-root')
    const start = Date.UTC(2026, 0, 1)
    for (let i = 0; i < 100; i += 1) {
      const dayId = new Date(start + i * 86_400_000).toISOString().slice(0, 10)
      personalFull.graph.addDay(
        dayId,
        encodeNotebookDay({ dayId, humanTitle: `Day ${i}`, contentMd: `Personal note ${i}` }),
      )
      teamFull.graph.addDay(
        dayId,
        encodeNotebookDay({ dayId, humanTitle: `Day ${i}`, contentMd: `Team note ${i}` }),
      )
    }

    const personalProfile = await profiles.createOrUpdate({
      provider: 'onedrive',
      providerAccountId: 'ms-pag',
      providerEmail: 'pag@aitechnologies.it',
      providerName: 'Pag',
      target: { folder: personalFull.folder, folderName: 'Personal 100' },
      timeZone: 'UTC',
      refreshToken: 'ms-pag-p',
    })
    const teamProfile = await profiles.createOrUpdate({
      provider: 'onedrive',
      providerAccountId: 'ms-pag',
      providerEmail: 'pag@aitechnologies.it',
      providerName: 'Pag',
      target: { folder: teamFull.folder, folderName: 'Team 100' },
      timeZone: 'UTC',
      refreshToken: 'ms-pag-t',
    })
    const conn = await connections.createConnection([
      { role: 'personal', profileId: personalProfile.profileId },
      { role: 'team', profileId: teamProfile.profileId },
    ])
    const { token } = await tokens.createForConnection(conn.connectionId, 'Pagination PAT')

    const makeRouter = (
      pGraph: ReturnType<typeof createNamespacedGraph>,
      tGraph: ReturnType<typeof createNamespacedGraph>,
    ): typeof fetch =>
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url === 'https://login.microsoftonline.com/common/oauth2/v2.0/token') {
          const params = new URLSearchParams(String(init?.body ?? ''))
          return Response.json({
            access_token: params.get('refresh_token') === 'ms-pag-p' ? 'p-access' : 't-access',
            refresh_token: params.get('refresh_token'),
            expires_in: 3600,
          })
        }
        if (pGraph.matches(url)) return pGraph.handle(input, init)
        if (tGraph.matches(url)) return tGraph.handle(input, init)
        throw new Error(`Unexpected pagination fetch: ${url}`)
      })

    // Case 1: 100 non-empty matching files per workspace with limit: 200 -> page 1 returns 160 + has_more: true + cursor, page 2 returns remaining 40.
    const fullRouter = makeRouter(personalFull, teamFull)
    const page1 = parseToolJson(
      (await mcpCall(env, token, 'tools/call', { name: 'list_days', arguments: { limit: 200 } }, fullRouter)).body.result,
    ) as {
      count: number
      has_more: boolean
      next_cursor?: { before_day_id: string; before_workspace?: string }
      days: Array<{ workspace: string; day_id: string }>
    }
    expect(page1.count).toBe(160)
    expect(page1.has_more).toBe(true)
    expect(page1.next_cursor).toBeTruthy()

    const page2 = parseToolJson(
      (
        await mcpCall(
          env,
          token,
          'tools/call',
          { name: 'list_days', arguments: { limit: 200, ...page1.next_cursor } },
          fullRouter,
        )
      ).body.result,
    ) as {
      count: number
      has_more: boolean
      next_cursor?: { before_day_id: string; before_workspace?: string }
      days: Array<{ workspace: string; day_id: string }>
    }
    expect(page2.count).toBe(40)
    expect(page2.has_more).toBe(false)
    expect(page2.next_cursor).toBeUndefined()
    const combinedKeys = new Set([...page1.days, ...page2.days].map((d) => `${d.workspace}:${d.day_id}`))
    expect(combinedKeys.size).toBe(200)

    // Case 2: newest 80 files are empty (filtered out by include_empty: false), oldest 20 have content.
    // Page 1 returns 0 days yet MUST still return has_more: true + next_cursor to advance into the older non-empty days!
    const personalSparse = createNamespacedGraph('p-drive', 'p-root')
    const teamSparse = createNamespacedGraph('t-drive', 't-root')
    for (let i = 0; i < 100; i += 1) {
      const dayId = new Date(start + i * 86_400_000).toISOString().slice(0, 10)
      personalSparse.graph.addDay(
        dayId,
        encodeNotebookDay({ dayId, humanTitle: `Day ${i}`, contentMd: i < 20 ? `Older personal note ${i}` : '' }),
      )
      teamSparse.graph.addDay(
        dayId,
        encodeNotebookDay({ dayId, humanTitle: `Day ${i}`, contentMd: i < 20 ? `Older team note ${i}` : '' }),
      )
    }
    const sparseRouter = makeRouter(personalSparse, teamSparse)
    const sparse1 = parseToolJson(
      (
        await mcpCall(
          env,
          token,
          'tools/call',
          { name: 'list_days', arguments: { limit: 200, include_empty: false } },
          sparseRouter,
        )
      ).body.result,
    ) as {
      count: number
      has_more: boolean
      next_cursor?: { before_day_id: string; before_workspace?: string }
      days: Array<{ workspace: string; day_id: string }>
    }
    expect(sparse1.count).toBe(0)
    expect(sparse1.has_more).toBe(true)
    expect(sparse1.next_cursor).toEqual({ before_day_id: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) })

    const sparse2 = parseToolJson(
      (
        await mcpCall(
          env,
          token,
          'tools/call',
          { name: 'list_days', arguments: { limit: 200, include_empty: false, ...sparse1.next_cursor } },
          sparseRouter,
        )
      ).body.result,
    ) as {
      count: number
      has_more: boolean
      days: Array<{ workspace: string; day_id: string }>
    }
    expect(sparse2.count).toBe(40)
    expect(sparse2.has_more).toBe(false)
  })

  it('rejects a hosted OneDrive missing-day read when the notebook folder itself disappeared', async () => {
    const db = new SqliteD1()
    const env = createEnv(db)
    const profiles = new ProviderProfileRepository(env.MCP_DB, ENCRYPTION_SECRET)
    const connections = new McpConnectionRepository(env.MCP_DB, ENCRYPTION_SECRET)
    const tokens = new McpPersonalTokenRepository(env.MCP_DB)
    const personal = createNamespacedGraph('p-drive', 'p-root')
    const personalProfile = await profiles.createOrUpdate({
      provider: 'onedrive', providerAccountId: 'ms-missing', providerEmail: 'm@aitechnologies.it', providerName: 'Missing',
      target: { folder: personal.folder, folderName: 'Personal' }, timeZone: 'UTC', refreshToken: 'ms-missing-p',
    })
    const conn = await connections.createConnection([
      { role: 'personal', profileId: personalProfile.profileId },
    ])
    const { token } = await tokens.createForConnection(conn.connectionId, 'Missing folder PAT')
    // Remove the notebook folder itself before reading a non-existent day.
    personal.graph.items.delete(personal.graph.folder)
    const missingRouter: typeof fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === 'https://login.microsoftonline.com/common/oauth2/v2.0/token') {
        return Response.json({ access_token: 'p-access', refresh_token: 'ms-missing-p', expires_in: 3600 })
      }
      if (personal.matches(url)) return personal.handle(input, init)
      throw new Error(`Unexpected fetch: ${url}`)
    })
    const result = await mcpCall(
      env,
      token,
      'tools/call',
      { name: 'get_day', arguments: { workspace: 'personal', day_id: '2026-10-09' } },
      missingRouter,
    )
    expect(result.body.result?.isError).toBe(true)
    expect(result.body.result?.content?.[0]?.text).toContain('notebook folder is missing')
  })

  it('publishes hosted OneDrive MCP updates to the same lowercased room as Pages daily-events for mixed-case folders', async () => {
    const { onRequestPost: dailyEventsPost } = await import('../../functions/api/onedrive/daily-events')
    const db = new SqliteD1()
    const mcpRoomIds: string[] = []
    const pagesRoomIds: string[] = []
    const env = {
      ...createEnv(db),
      ONEDRIVE_EVENTS: {
        idFromName: (name: string) => { mcpRoomIds.push(name); return name },
        get: () => ({ fetch: vi.fn(async () => new Response(null, { status: 204 })) }),
      } as unknown as DurableObjectNamespace,
    }
    const profiles = new ProviderProfileRepository(env.MCP_DB, ENCRYPTION_SECRET)
    const connections = new McpConnectionRepository(env.MCP_DB, ENCRYPTION_SECRET)
    const tokens = new McpPersonalTokenRepository(env.MCP_DB)
    const mixed = createNamespacedGraph('Drive-Mixed', 'Folder-Mixed')
    const personalProfile = await profiles.createOrUpdate({
      provider: 'onedrive', providerAccountId: 'ms-mixed', providerEmail: 'm@aitechnologies.it', providerName: 'Mixed',
      target: { folder: mixed.folder, folderName: 'Mixed Folder' }, timeZone: 'UTC', refreshToken: 'ms-mixed-p',
    })
    const conn = await connections.createConnection([
      { role: 'personal', profileId: personalProfile.profileId },
    ])
    const { token } = await tokens.createForConnection(conn.connectionId, 'Mixed PAT')
    const router: typeof fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === 'https://login.microsoftonline.com/common/oauth2/v2.0/token') {
        return Response.json({ access_token: 'p-access', refresh_token: 'ms-mixed-p', expires_in: 3600 })
      }
      if (mixed.matches(url)) return mixed.handle(input, init)
      throw new Error(`Unexpected fetch: ${url}`)
    })
    const written = await mcpCall(
      env,
      token,
      'tools/call',
      { name: 'add_to_day', arguments: { workspace: 'personal', day_id: '2026-10-10', content_md: 'Agent note', operation_id: 'op-mixed-1' } },
      router,
    )
    expect(written.body.result?.isError).toBeUndefined()
    expect(mcpRoomIds).toHaveLength(1)

    // Subscribe through Pages daily-events with differently-cased Graph IDs and verify exact room parity.
    vi.stubGlobal('fetch', async () => Response.json({
      id: 'FOLDER-MIXED', name: 'Mixed Folder', eTag: 'v1', folder: {}, parentReference: { driveId: 'DRIVE-MIXED', id: 'root' },
    }))
    try {
      const sub = await dailyEventsPost({
        env: {
          ONEDRIVE_TOKEN_ENCRYPTION_KEY: 'pages-key',
          ONEDRIVE_EVENTS: {
            idFromName: (name: string) => { pagesRoomIds.push(name); return name },
            get: () => ({ fetch: vi.fn(async () => new Response(null, { status: 204 })) }),
          },
        },
        request: new Request('https://rivolo.test/api/onedrive/daily-events', {
          method: 'POST',
          headers: { Origin: 'https://rivolo.test', 'X-Requested-With': 'XmlHttpRequest', Authorization: 'Bearer token' },
          body: JSON.stringify({ folder: '/drives/DRIVE-MIXED/items/FOLDER-MIXED', action: 'subscribe', sender: 'browser-1' }),
        }),
      } as never) as Response
      expect(sub.status).toBe(200)
      expect(pagesRoomIds).toEqual(mcpRoomIds)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('re-verifies token, connection, membership, profile, and write scope right before committing to OneDrive', async () => {
    const cases: Array<{
      name: string
      revoke: (ctx: {
        tokens: McpPersonalTokenRepository
        connections: McpConnectionRepository
        profiles: ProviderProfileRepository
        tokenId: string
        connectionId: string
        profileId: string
      }) => Promise<void>
      authenticateOverride?: (
        real: RemoteMcpDependencies['authenticate'],
      ) => RemoteMcpDependencies['authenticate']
      expectedMessage: RegExp
    }> = [
      {
        name: 'revoked personal token',
        revoke: async ({ tokens, connectionId, tokenId }) => {
          await tokens.revokeForConnection(connectionId, tokenId)
        },
        expectedMessage: /turned off, so nothing was written/i,
      },
      {
        name: 'revoked workspace membership',
        revoke: async ({ connections, connectionId }) => {
          await connections.revokeMember(connectionId, 'team')
        },
        expectedMessage: /turned off, so nothing was written/i,
      },
      {
        name: 'revoked profile',
        revoke: async ({ profiles, profileId }) => {
          await profiles.revoke(profileId)
        },
        expectedMessage: /turned off, so nothing was written/i,
      },
      {
        name: 'revoked connection',
        revoke: async ({ connections, connectionId }) => {
          await connections.revokeConnection(connectionId)
        },
        expectedMessage: /turned off, so nothing was written/i,
      },
      {
        name: 'lost notes:write scope',
        revoke: async () => {},
        authenticateOverride: (real) => {
          let calls = 0
          return async (request, env) => {
            calls += 1
            const auth = await real(request, env)
            if (calls > 1 && auth && 'token' in auth && auth.token) {
              return { ...auth, token: { ...auth.token, scopes: ['notes:read'] } }
            }
            return auth
          }
        },
        expectedMessage: /turned off, so nothing was written/i,
      },
      {
        name: 'transient auth store error',
        revoke: async () => {},
        authenticateOverride: (real) => {
          let calls = 0
          return async (request, env) => {
            calls += 1
            if (calls > 1) throw new Error('D1 read failed')
            return real(request, env)
          }
        },
        expectedMessage: /could not be confirmed, so nothing was written/i,
      },
    ]

    for (const [index, scenario] of cases.entries()) {
      const db = new SqliteD1()
      const published: Array<{ room: string; body: unknown }> = []
      const env = createEnv(db, published)
      const profiles = new ProviderProfileRepository(env.MCP_DB, ENCRYPTION_SECRET)
      const connections = new McpConnectionRepository(env.MCP_DB, ENCRYPTION_SECRET)
      const tokens = new McpPersonalTokenRepository(env.MCP_DB)
      const teamGraph = createNamespacedGraph('team-guard', 'team-root')
      teamGraph.graph.addDay(
        '2026-10-12',
        encodeNotebookDay({ dayId: '2026-10-12', humanTitle: 'Oct 12, 2026', contentMd: 'Original' }),
      )

      const teamProfile = await profiles.createOrUpdate({
        provider: 'onedrive',
        providerAccountId: 'ms-guard',
        providerEmail: 'guard@aitechnologies.it',
        providerName: 'Guard',
        target: { folder: teamGraph.folder, folderName: 'Team Guard' },
        timeZone: 'UTC',
        refreshToken: 'ms-guard-ref',
      })
      const conn = await connections.createConnection([
        { role: 'team', profileId: teamProfile.profileId },
      ])
      const createdToken = await tokens.createForConnection(conn.connectionId, `PAT ${scenario.name}`)

      teamGraph.graph.afterBytes(async () => {
        await scenario.revoke({
          tokens,
          connections,
          profiles,
          tokenId: createdToken.tokenId,
          connectionId: conn.connectionId,
          profileId: teamProfile.profileId,
        })
      })

      const result = await mcpCall(
        env,
        createdToken.token,
        'tools/call',
        {
          name: 'add_to_day',
          arguments: {
            workspace: 'team',
            day_id: '2026-10-12',
            content_md: `Blocked (${scenario.name})`,
            operation_id: `op-guard-${index}`,
          },
        },
        teamGraph.handle,
        scenario.authenticateOverride
          ? { authenticate: scenario.authenticateOverride(authenticateRemoteMcpBearer) }
          : {},
      )

      expect(result.body.result?.isError, scenario.name).toBe(true)
      expect(result.body.result?.content?.[0]?.text, scenario.name).toMatch(scenario.expectedMessage)
      // Zero Graph commits landed and no live notification was published.
      expect(teamGraph.graph.texts.get('file-2026-10-12'), scenario.name).not.toContain('Blocked')
      expect(published, scenario.name).toHaveLength(0)
      // Pre-commit refusal releases the operation reservation instead of leaving it ambiguous.
      expect(
        db.get('SELECT COUNT(*) AS count FROM mcp_write_operations')?.count,
        scenario.name,
      ).toBe(0)
    }
  })

  it('classifies OneDrive confirmed refusals, post-send 408/5xx/network/early-commit ambiguity, retryable 409 conflicts, and commit-time 404 vanished days', async () => {
    const setupOneDriveServer = async (dayContent?: string) => {
      const db = new SqliteD1()
      const env = createEnv(db)
      const profiles = new ProviderProfileRepository(env.MCP_DB, ENCRYPTION_SECRET)
      const connections = new McpConnectionRepository(env.MCP_DB, ENCRYPTION_SECRET)
      const tokens = new McpPersonalTokenRepository(env.MCP_DB)
      const graph = createNamespacedGraph('class-drive', 'class-root')
      if (dayContent !== undefined) {
        graph.graph.addDay(
          '2026-10-15',
          encodeNotebookDay({ dayId: '2026-10-15', humanTitle: 'Oct 15, 2026', contentMd: dayContent }),
        )
      }
      const profile = await profiles.createOrUpdate({
        provider: 'onedrive',
        providerAccountId: 'ms-class',
        providerEmail: 'class@aitechnologies.it',
        providerName: 'Class',
        target: { folder: graph.folder, folderName: 'Class Folder' },
        timeZone: 'UTC',
        refreshToken: 'ms-class-ref',
      })
      const conn = await connections.createConnection([
        { role: 'personal', profileId: profile.profileId },
      ])
      const { token } = await tokens.createForConnection(conn.connectionId, 'Classification PAT')
      return { db, env, graph, token }
    }

    const isCommitPut = (url: string, init?: RequestInit) =>
      init?.method === 'PUT' &&
      url.startsWith('https://graph.microsoft.com/v1.0/drives/class-drive/items/') &&
      !url.includes('/content') &&
      typeof init.body === 'string' &&
      init.body.includes('@microsoft.graph.sourceUrl') &&
      init.body.includes('"2026-10-15.md"')

    // 1. Pre-commit failure (upload session creation returns 500) releases the operation so replay succeeds.
    {
      const { db, env, graph, token } = await setupOneDriveServer('Start')
      let failSession = true
      const router: typeof fetch = async (input, init) => {
        const url = String(input)
        if (failSession && url.includes('/createUploadSession') && !url.includes('.rivolo-condition-')) {
          failSession = false
          return new Response('session unavailable', { status: 500 })
        }
        return graph.handle(input, init)
      }
      const failed = await mcpCall(
        env, token, 'tools/call',
        { name: 'add_to_day', arguments: { workspace: 'personal', day_id: '2026-10-15', content_md: 'Retry me', operation_id: 'op-precommit-500' } },
        router,
      )
      expect(failed.body.result?.isError).toBe(true)
      expect(db.get('SELECT COUNT(*) AS count FROM mcp_write_operations')?.count).toBe(0)

      const replayed = await mcpCall(
        env, token, 'tools/call',
        { name: 'add_to_day', arguments: { workspace: 'personal', day_id: '2026-10-15', content_md: 'Retry me', operation_id: 'op-precommit-500' } },
        router,
      )
      expect(replayed.body.result?.isError).toBeUndefined()
      expect(graph.graph.texts.get('file-2026-10-15')).toContain('Retry me')
    }

    // 2. Post-send Graph 403 refusal releases the operation so replay succeeds once access returns.
    {
      const { db, env, graph, token } = await setupOneDriveServer('Start')
      let refuseCommit = true
      const router: typeof fetch = async (input, init) => {
        const url = String(input)
        if (refuseCommit && isCommitPut(url, init)) {
          refuseCommit = false
          return new Response('forbidden', { status: 403 })
        }
        return graph.handle(input, init)
      }
      const refused = await mcpCall(
        env, token, 'tools/call',
        { name: 'add_to_day', arguments: { workspace: 'personal', day_id: '2026-10-15', content_md: 'After 403', operation_id: 'op-postsend-403' } },
        router,
      )
      expect(refused.body.result?.isError).toBe(true)
      expect(db.get('SELECT COUNT(*) AS count FROM mcp_write_operations')?.count).toBe(0)

      const replayed = await mcpCall(
        env, token, 'tools/call',
        { name: 'add_to_day', arguments: { workspace: 'personal', day_id: '2026-10-15', content_md: 'After 403', operation_id: 'op-postsend-403' } },
        router,
      )
      expect(replayed.body.result?.isError).toBeUndefined()
      expect(graph.graph.texts.get('file-2026-10-15')).toContain('After 403')
    }

    // 3. Post-send HTTP 408, HTTP 500, and network failure keep the operation reserved as ambiguous.
    for (const fault of [
      { label: '408', trigger: async () => new Response('timeout', { status: 408 }) },
      { label: '500', trigger: async () => new Response('server error', { status: 500 }) },
      { label: 'network', trigger: async () => { throw new TypeError('connection reset') } },
    ]) {
      const { db, env, graph, token } = await setupOneDriveServer('Start')
      let commitAttempts = 0
      const router: typeof fetch = async (input, init) => {
        const url = String(input)
        if (isCommitPut(url, init)) {
          commitAttempts += 1
          return fault.trigger()
        }
        return graph.handle(input, init)
      }
      const opId = `op-ambiguous-${fault.label}`
      const first = await mcpCall(
        env, token, 'tools/call',
        { name: 'add_to_day', arguments: { workspace: 'personal', day_id: '2026-10-15', content_md: `Ambiguous ${fault.label}`, operation_id: opId } },
        router,
      )
      expect(first.body.result?.isError, fault.label).toBe(true)
      expect(first.body.result?.content?.[0]?.text, fault.label).toContain('outcome is unknown')
      expect(db.get('SELECT COUNT(*) AS count FROM mcp_write_operations')?.count, fault.label).toBe(1)

      // Replaying the same operation_id does NOT send a second Graph commit.
      const replay = await mcpCall(
        env, token, 'tools/call',
        { name: 'add_to_day', arguments: { workspace: 'personal', day_id: '2026-10-15', content_md: `Ambiguous ${fault.label}`, operation_id: opId } },
        router,
      )
      expect(replay.body.result?.isError, fault.label).toBe(true)
      expect(replay.body.result?.content?.[0]?.text, fault.label).toMatch(/still pending|outcome is ambiguous/i)
      expect(commitAttempts, fault.label).toBe(1)
    }

    // 4. Early-committed UndeferredUpload (chunk PUT returns 201 Created) stays ambiguous.
    {
      const { db, env, graph, token } = await setupOneDriveServer('Start')
      // Warm up the disposable probe first by letting probe sessions succeed and only returning 201 on the real day chunk PUT.
      let probeSessionsSeen = 0
      let noteUploadUrl: string | null = null
      const router: typeof fetch = async (input, init) => {
        const url = String(input)
        if (url.includes('/createUploadSession')) {
          const isProbe = typeof init?.body === 'string' && init.body.includes('.rivolo-condition-')
          const res = await graph.handle(input, init)
          if (isProbe) {
            probeSessionsSeen += 1
            return res
          }
          const payload = (await res.json()) as { uploadUrl: string }
          noteUploadUrl = payload.uploadUrl
          return Response.json(payload)
        }
        if (init?.method === 'PUT' && noteUploadUrl && url === noteUploadUrl) {
          return Response.json({ id: 'file-2026-10-15', name: '2026-10-15.md', eTag: 'v-early', file: {} }, { status: 201 })
        }
        return graph.handle(input, init)
      }
      const early = await mcpCall(
        env, token, 'tools/call',
        { name: 'add_to_day', arguments: { workspace: 'personal', day_id: '2026-10-15', content_md: 'Early commit', operation_id: 'op-early-201' } },
        router,
      )
      expect(probeSessionsSeen).toBeGreaterThanOrEqual(2)
      expect(early.body.result?.isError).toBe(true)
      expect(early.body.result?.content?.[0]?.text).toContain('outcome is unknown')
      expect(db.get('SELECT COUNT(*) AS count FROM mcp_write_operations')?.count).toBe(1)
    }

    // 5. Retryable GraphConflict (409) retries and succeeds; exhausting 3 conflicts releases the operation.
    {
      const { db, env, graph, token } = await setupOneDriveServer('Start')
      let conflictsLeft = 1
      const router: typeof fetch = async (input, init) => {
        const url = String(input)
        if (conflictsLeft > 0 && isCommitPut(url, init)) {
          conflictsLeft -= 1
          return new Response('conflict', { status: 409 })
        }
        return graph.handle(input, init)
      }
      const retried = await mcpCall(
        env, token, 'tools/call',
        { name: 'add_to_day', arguments: { workspace: 'personal', day_id: '2026-10-15', content_md: 'Retried 409', operation_id: 'op-409-retry' } },
        router,
      )
      expect(retried.body.result?.isError).toBeUndefined()
      expect(parseToolJson(retried.body.result)).toMatchObject({ conflictRetries: 1 })

      // Always-409 exhausts retries cleanly and releases the operation reservation.
      const always409: typeof fetch = async (input, init) =>
        isCommitPut(String(input), init) ? new Response('conflict', { status: 409 }) : graph.handle(input, init)
      const exhausted = await mcpCall(
        env, token, 'tools/call',
        { name: 'add_to_day', arguments: { workspace: 'personal', day_id: '2026-10-15', content_md: 'Exhausted', operation_id: 'op-409-exhaust' } },
        always409,
      )
      expect(exhausted.body.result?.isError).toBe(true)
      expect(exhausted.body.result?.content?.[0]?.text).toContain('changed repeatedly')
      expect(
        db.get(`SELECT COUNT(*) AS count FROM mcp_write_operations WHERE operation_id = 'op-409-exhaust'`)?.count,
      ).toBe(0)
    }

    // 6. Commit-time 404 on an existing file converts to GraphConflict(404) -> re-stat null -> onVanished
    // and keeps the operation reserved without recreating the deleted day.
    {
      const { db, env, graph, token } = await setupOneDriveServer('Existing day')
      let commit404 = true
      const router: typeof fetch = async (input, init) => {
        const url = String(input)
        if (commit404 && isCommitPut(url, init)) {
          commit404 = false
          graph.graph.items.delete('/drives/drive/items/file-2026-10-15')
          graph.graph.texts.delete('file-2026-10-15')
          return new Response('not found', { status: 404 })
        }
        return graph.handle(input, init)
      }
      const vanished = await mcpCall(
        env, token, 'tools/call',
        { name: 'add_to_day', arguments: { workspace: 'personal', day_id: '2026-10-15', content_md: 'Do not recreate', operation_id: 'op-404-vanished' } },
        router,
      )
      expect(vanished.body.result?.isError).toBe(true)
      expect(vanished.body.result?.content?.[0]?.text).toContain('outcome is unknown')
      expect(graph.graph.texts.get('file-2026-10-15')).toBeUndefined()
      expect(db.get('SELECT COUNT(*) AS count FROM mcp_write_operations')?.count).toBe(1)
    }
  })
})
