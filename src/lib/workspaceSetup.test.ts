// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { closeStorage, createStorage, type Storage } from '../test/helpers/storage'

let storage: Storage

beforeEach(async () => {
  storage = await createStorage()
  vi.stubEnv('VITE_APP_IDENTITY', 'ait')
})

afterEach(() => {
  vi.unstubAllEnvs()
  closeStorage(storage)
})

const load = async () => {
  const runtime = await import('./workspaceRuntime')
  const setup = await import('./workspaceSetup')
  await runtime.useWorkspaceStore.getState().initialize()
  const { registry } = runtime.useWorkspaceStore.getState()
  const { workspaceIdForRole } = await import('./workspaceRegistry')
  return {
    ...runtime,
    ...setup,
    personalId: workspaceIdForRole(registry!, 'personal'),
    teamId: workspaceIdForRole(registry!, 'team'),
  }
}

it('binds Team to the shared folder with the account that signed in for Personal', async () => {
  vi.stubEnv('VITE_TEAM_ONEDRIVE_FOLDER', 'https://contoso-my.sharepoint.com/:f:/g/personal/team/rivolo')
  const { planOneDriveSetup, finishOneDriveSetup, oneDriveSetupConnections, oneDriveSetupRoles, getWorkspaceProviders, personalId, teamId } = await load()

  expect(await planOneDriveSetup()).toEqual({
    personalId,
    team: { id: teamId, folder: 'https://contoso-my.sharepoint.com/:f:/g/personal/team/rivolo' },
  })

  // As the redirect would leave it: the request saved, Personal signed in.
  window.sessionStorage.setItem('rivolo.workspace.onedrive-setup', JSON.stringify({ ...await planOneDriveSetup(), oauthState: 'hero-state' }))
  // The exchange gives Team its own copy of the sign-in, only for this sign-in.
  expect(await oneDriveSetupConnections(personalId, 'hero-state')).toEqual([teamId])
  expect(await oneDriveSetupConnections(personalId, 'other-state')).toEqual([])
  // The Agent access request covers exactly the workspaces this sign-in sets up.
  expect(oneDriveSetupRoles('hero-state')).toEqual(['personal', 'team'])
  expect(oneDriveSetupRoles('other-state')).toEqual([])
  // Started from Team's screen, the sign-in runs in Team and Personal gets the copy.
  expect(await oneDriveSetupConnections(teamId, 'hero-state')).toEqual([personalId])
  const personal = getWorkspaceProviders(personalId)
  await personal.oneDriveState.updateOneDriveFilePath('/Rivolo')
  await personal.oneDriveState.updateOneDriveState({ connected: true, accountId: 'alice', accountEmail: 'alice@contoso.com', accountName: 'Alice' })
  await personal.sync.setActiveProviderId('onedrive')

  const personalAfter = await personal.oneDriveState.getOneDriveState()
  const bound = await finishOneDriveSetup(personalId, 'hero-state', [teamId])
  const team = getWorkspaceProviders(teamId)
  const teamAfter = await team.oneDriveState.getOneDriveState()
  expect(bound).toEqual([
    { role: 'personal', workspaceId: personalId, accountId: 'alice', targetGeneration: personalAfter.targetGeneration },
    { role: 'team', workspaceId: teamId, accountId: 'alice', targetGeneration: teamAfter.targetGeneration },
  ])
  expect(await team.sync.getActiveProviderId()).toBe('onedrive')
  expect(teamAfter).toMatchObject({
    connected: true,
    accountId: 'alice',
    accountEmail: 'alice@contoso.com',
    filePath: 'https://contoso-my.sharepoint.com/:f:/g/personal/team/rivolo',
  })
  expect(personalAfter.filePath).toBe('/Rivolo')
  // The request is used once.
  expect(await finishOneDriveSetup(personalId, 'hero-state')).toBeNull()
  expect(await planOneDriveSetup()).toBeNull()
})

it('sets up only Personal when the deployment names no Team folder', async () => {
  const { planOneDriveSetup, finishOneDriveSetup, getWorkspaceProviders, personalId, teamId } = await load()
  expect(await planOneDriveSetup()).toEqual({ personalId, team: null })

  window.sessionStorage.setItem('rivolo.workspace.onedrive-setup', JSON.stringify({ personalId, team: null, oauthState: 'hero-state' }))
  const personalState = await getWorkspaceProviders(personalId).oneDriveState.updateOneDriveState({ connected: true, accountId: 'alice' })
  expect(await finishOneDriveSetup(personalId, 'hero-state')).toEqual([
    { role: 'personal', workspaceId: personalId, accountId: 'alice', targetGeneration: personalState.targetGeneration },
  ])
  expect(await getWorkspaceProviders(teamId).sync.getActiveProviderId()).toBeNull()
})

it('ignores a cancelled setup when a later sign-in from Settings completes', async () => {
  vi.stubEnv('VITE_TEAM_ONEDRIVE_FOLDER', '/Team')
  const { planOneDriveSetup, finishOneDriveSetup, getWorkspaceProviders, personalId, teamId } = await load()
  // The hero sign-in was cancelled at Microsoft; its request is still stored.
  window.sessionStorage.setItem('rivolo.workspace.onedrive-setup', JSON.stringify({ ...await planOneDriveSetup(), oauthState: 'hero-state' }))
  await getWorkspaceProviders(personalId).oneDriveState.updateOneDriveState({ connected: true, accountId: 'alice' })

  expect(await finishOneDriveSetup(personalId, 'settings-state')).toBeNull()
  expect(await getWorkspaceProviders(teamId).sync.getActiveProviderId()).toBeNull()
  expect(window.sessionStorage.getItem('rivolo.workspace.onedrive-setup')).toBeNull()
})

it('leaves Team alone and excludes it from onboarding bindings when it signed in on its own while setup ran', async () => {
  vi.stubEnv('VITE_TEAM_ONEDRIVE_FOLDER', '/Team')
  const { planOneDriveSetup, finishOneDriveSetup, getWorkspaceProviders, personalId, teamId } = await load()
  window.sessionStorage.setItem('rivolo.workspace.onedrive-setup', JSON.stringify({ ...await planOneDriveSetup(), oauthState: 'hero-state' }))
  const personalState = await getWorkspaceProviders(personalId).oneDriveState.updateOneDriveState({ connected: true, accountId: 'alice' })

  // The server kept Team's own sign-in, so the exchange reports no copy for Team.
  expect(await finishOneDriveSetup(personalId, 'hero-state', [])).toEqual([
    { role: 'personal', workspaceId: personalId, accountId: 'alice', targetGeneration: personalState.targetGeneration },
  ])
  expect(await getWorkspaceProviders(teamId).sync.getActiveProviderId()).toBeNull()
  expect((await getWorkspaceProviders(teamId).oneDriveState.getOneDriveState()).accountId).toBeNull()
})

it('binds Personal with its own folder when the setup started from Team', async () => {
  vi.stubEnv('VITE_TEAM_ONEDRIVE_FOLDER', '/Team')
  const { planOneDriveSetup, finishOneDriveSetup, getWorkspaceProviders, personalId, teamId } = await load()
  window.sessionStorage.setItem('rivolo.workspace.onedrive-setup', JSON.stringify({ ...await planOneDriveSetup(), oauthState: 'team-state' }))
  const team = getWorkspaceProviders(teamId)
  await team.oneDriveState.updateOneDriveFilePath('/Team')
  const teamAfter = await team.oneDriveState.updateOneDriveState({ connected: true, accountId: 'alice', accountEmail: 'alice@contoso.com' })
  await team.sync.setActiveProviderId('onedrive')

  const bound = await finishOneDriveSetup(teamId, 'team-state', [personalId])
  const personal = getWorkspaceProviders(personalId)
  const personalAfter = await personal.oneDriveState.getOneDriveState()
  expect(bound).toEqual([
    { role: 'team', workspaceId: teamId, accountId: 'alice', targetGeneration: teamAfter.targetGeneration },
    { role: 'personal', workspaceId: personalId, accountId: 'alice', targetGeneration: personalAfter.targetGeneration },
  ])
  expect(await personal.sync.getActiveProviderId()).toBe('onedrive')
  expect(personalAfter).toMatchObject({ connected: true, accountId: 'alice', filePath: '/Rivolo' })
})

it('snapshots workspace generations and skips any secondary workspace that changed before or during exchange', async () => {
  vi.stubEnv('VITE_TEAM_ONEDRIVE_FOLDER', '/Team')
  const { startOneDriveSetup, oneDriveSetupConnections, finishOneDriveSetup, getWorkspaceProviders, personalId, teamId } = await load()
  const personal = getWorkspaceProviders(personalId)
  const team = getWorkspaceProviders(teamId)
  let capturedState = ''
  const startSpy = vi.spyOn(personal.oneDriveAuth, 'startOneDriveAuth').mockImplementation(async (beforeRedirect) => {
    capturedState = 'snap-state'
    beforeRedirect?.(capturedState)
  })
  try {
    await startOneDriveSetup(personalId)
  } finally {
    startSpy.mockRestore()
  }
  expect(capturedState).toBe('snap-state')
  expect(await oneDriveSetupConnections(personalId, capturedState)).toEqual([teamId])

  // If Team's OneDrive target generation changes before exchange, alsoConnect excludes it.
  await team.oneDriveState.updateOneDriveFilePath('/CustomTeam')
  expect(await oneDriveSetupConnections(personalId, capturedState)).toEqual([])

  // Even if alsoConnected still named Team, finishOneDriveSetup revalidates and excludes it from bindings.
  await personal.oneDriveState.updateOneDriveState({ connected: true, accountId: 'alice' })
  const personalState = await personal.oneDriveState.getOneDriveState()
  expect(await finishOneDriveSetup(personalId, capturedState, [teamId], personalState.targetGeneration)).toEqual([
    { role: 'personal', workspaceId: personalId, accountId: 'alice', targetGeneration: personalState.targetGeneration },
  ])
  expect(await team.sync.getActiveProviderId()).toBeNull()
  expect((await team.oneDriveState.getOneDriveState()).filePath).toBe('/CustomTeam')
})

it('refuses to bind secondary workspaces or emit onboarding bindings when initiating generation changed after sign-in', async () => {
  vi.stubEnv('VITE_TEAM_ONEDRIVE_FOLDER', '/Team')
  const { planOneDriveSetup, finishOneDriveSetup, getWorkspaceProviders, personalId, teamId } = await load()
  const teamBefore = await getWorkspaceProviders(teamId).oneDriveState.getOneDriveState()
  window.sessionStorage.setItem('rivolo.workspace.onedrive-setup', JSON.stringify({
    ...await planOneDriveSetup(),
    oauthState: 'gen-state',
    snapshots: { [teamId]: { targetGeneration: teamBefore.targetGeneration, activeProvider: null } },
  }))
  const personal = getWorkspaceProviders(personalId)
  const afterSignIn = await personal.oneDriveState.updateOneDriveState({ connected: true, accountId: 'alice' })
  // Simulate an external change incrementing Personal's generation before finishOneDriveSetup runs.
  await personal.oneDriveState.updateOneDriveFilePath('/Other')
  expect(await finishOneDriveSetup(personalId, 'gen-state', [teamId], afterSignIn.targetGeneration)).toEqual([])
  expect(await getWorkspaceProviders(teamId).sync.getActiveProviderId()).toBeNull()
})
