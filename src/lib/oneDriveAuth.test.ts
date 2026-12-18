import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const updateState = vi.hoisted(() => vi.fn())
const getState = vi.hoisted(() => vi.fn())
const getSyncState = vi.hoisted(() => vi.fn())
vi.mock('./oneDriveState', () => ({ updateOneDriveState: updateState, getOneDriveState: getState }))
vi.mock('./syncState', async () => {
  const actual = await vi.importActual<typeof import('./syncState')>('./syncState')
  return { ...actual, getSyncState }
})
beforeEach(() => {
  vi.resetModules()
  sessionStorage.clear()
  updateState.mockReset().mockImplementation(async (updates: object) => ({
    connected: false, accountId: null, targetGeneration: 1, ...updates,
  }))
  getState.mockReset().mockResolvedValue({ connected: false, accountId: null, targetGeneration: 0 })
  getSyncState.mockReset().mockResolvedValue({ activeProvider: null })
})
afterEach(() => { vi.unstubAllGlobals() })
const session = (extra: Record<string, unknown> = {}) => sessionStorage.setItem('onedrive.oauth', JSON.stringify({
  state: 'expected', codeVerifier: 'verifier', createdAt: Date.now(), targetGeneration: 0, ...extra,
}))

describe('OneDrive OAuth browser flow', () => {
  it('explains missing OAuth endpoints when a plain Vite server returns HTML', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<!doctype html><html></html>')))
    await expect((await import('./oneDriveAuth')).startOneDriveAuth()).rejects.toThrow('OneDrive authentication API is unavailable')
    expect(sessionStorage.getItem('onedrive.oauth')).toBeNull()
  })

  it('rejects missing, expired, mismatched, and wrong-workspace OAuth sessions without exchanging a code', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const { completeOneDriveAuth } = await import('./oneDriveAuth')
    await expect(completeOneDriveAuth('missing', 'expected')).rejects.toThrow('expired')
    session()
    await expect(completeOneDriveAuth('mismatch', 'wrong')).rejects.toThrow('state mismatch')
    session({ workspaceId: 'team-workspace' })
    await expect(completeOneDriveAuth('wrong-ws', 'expected')).rejects.toThrow('workspace mismatch')
    session({ targetGeneration: undefined })
    await expect(completeOneDriveAuth('no-gen', 'expected')).rejects.toThrow('OneDrive settings changed during sign-in')
    session({ activeProvider: null })
    getSyncState.mockResolvedValueOnce({ activeProvider: 'dropbox' })
    await expect(completeOneDriveAuth('switched-provider', 'expected')).rejects.toThrow('OneDrive settings changed during sign-in')
    sessionStorage.setItem('onedrive.oauth', JSON.stringify({ state: 'expected', codeVerifier: 'verifier', createdAt: 1, targetGeneration: 0 }))
    await expect(completeOneDriveAuth('expired', 'expected')).rejects.toThrow('expired')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a stale sign-in when OneDrive settings change before exchange or during /me', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const { completeOneDriveAuth } = await import('./oneDriveAuth')

    // Generation changed before code exchange.
    session({ targetGeneration: 0 })
    getState.mockResolvedValue({ connected: false, accountId: null, targetGeneration: 2 })
    await expect(completeOneDriveAuth('stale-before', 'expected')).rejects.toThrow('OneDrive settings changed during sign-in')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(updateState).not.toHaveBeenCalled()

    // Generation changed while /me was in flight.
    session({ targetGeneration: 2 })
    getState
      .mockResolvedValueOnce({ connected: false, accountId: null, targetGeneration: 2 })
      .mockResolvedValueOnce({ connected: false, accountId: null, targetGeneration: 3 })
    fetchMock
      .mockResolvedValueOnce(Response.json({ accessToken: 'late-access', expiresAt: Date.now() + 3600_000 }))
      .mockResolvedValueOnce(Response.json({ id: 'user', displayName: 'Person', mail: 'person@example.com' }))
    await expect(completeOneDriveAuth('stale-after', 'expected')).rejects.toThrow('OneDrive settings changed during sign-in')
    expect(updateState).not.toHaveBeenCalled()
  })

  it('deduplicates StrictMode callbacks and never stores credentials in browser storage', async () => {
    session()
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ accessToken: 'secret-access', expiresAt: Date.now() + 3600_000 }))
      .mockResolvedValueOnce(Response.json({ id: 'user', displayName: 'Person', mail: 'person@example.com' }))
    vi.stubGlobal('fetch', fetchMock)
    const { completeOneDriveAuth, getOneDriveAccessToken } = await import('./oneDriveAuth')
    await Promise.all([completeOneDriveAuth('code', 'expected'), completeOneDriveAuth('code', 'expected')])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(sessionStorage.getItem('onedrive.oauth')).toBeNull()
    expect(JSON.stringify(updateState.mock.calls)).not.toContain('secret-access')
    expect(await getOneDriveAccessToken()).toBe('secret-access')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('marks the account disconnected when refresh credentials expire', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ message: 'Reconnect OneDrive' }, { status: 401 })))
    await expect((await import('./oneDriveAuth')).getOneDriveAccessToken()).rejects.toThrow('Reconnect OneDrive')
    expect(updateState).toHaveBeenCalledWith({ connected: false })
  })
})
