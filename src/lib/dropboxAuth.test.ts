import { afterEach, expect, it, vi } from 'vitest'
import { createDropboxAuth } from './dropboxAuth'

afterEach(() => vi.unstubAllGlobals())

it.each(['unavailable', 'different', 'matching'])('keeps the OAuth identity when the Dropbox profile is %s', async (scenario) => {
  const updateDropboxState = vi.fn()
  const auth = createDropboxAuth({ getDropboxState: vi.fn(), updateDropboxState })
  sessionStorage.setItem('dropbox.oauth', JSON.stringify({ state: scenario, codeVerifier: 'verifier' }))
  const profile = { account_id: scenario === 'matching' ? 'team' : 'personal', email: 'shared@example.test', name: { display_name: 'Alex' } }
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/api/dropbox/exchange') return Response.json({ accessToken: 'access', accountId: 'team', expiresAt: Date.now() + 3600000 })
    if (url === 'https://api.dropboxapi.com/2/users/get_current_account') {
      return scenario === 'unavailable' ? new Response(null, { status: 503 }) : Response.json(profile)
    }
    throw new Error(url)
  })

  await expect(auth.completeDropboxAuth('code', scenario)).resolves.toBe('team')
  expect(updateDropboxState).toHaveBeenNthCalledWith(1, {
    connected: true, accountId: 'team', accountEmail: null, accountName: null,
  })
  if (scenario === 'matching') {
    expect(updateDropboxState).toHaveBeenLastCalledWith({ accountEmail: profile.email, accountName: 'Alex' })
  } else {
    expect(updateDropboxState).toHaveBeenCalledTimes(1)
  }
})
