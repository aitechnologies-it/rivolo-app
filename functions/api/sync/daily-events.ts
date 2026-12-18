import { decryptToken, encryptToken, jsonResponse, validateMutationRequest } from '../../_lib/tokenCookie'
import { dropboxAllowedOrigins, type DropboxOAuthEnv } from '../../_lib/dropboxOAuth'
import { googleAllowedOrigins, type GoogleOAuthEnv } from '../../_lib/googleOAuth'
import { dayPath, missingDayRevision, missingLegacyRevision, roomName, validDay } from '../../_lib/oneDriveNotebook'
import { relayFetch } from '../../_lib/oneDriveRelay'

type Env = DropboxOAuthEnv & GoogleOAuthEnv & { ONEDRIVE_EVENTS?: DurableObjectNamespace }
type Provider = 'dropbox' | 'google-drive'
type EventRequest = {
  provider?: unknown
  folder?: unknown
  dayId?: unknown
  item?: unknown
  deleted?: unknown
  action?: unknown
  sender?: unknown
  revision?: unknown
}
type DropboxEntry = { id: string; '.tag': string; path_lower?: string; rev?: string; shared_folder_id?: string; sharing_info?: { shared_folder_id?: string } }
type DriveEntry = {
  id: string
  name: string
  mimeType: string
  parents?: string[]
  headRevisionId?: string
  trashed?: boolean
  appProperties?: Record<string, string>
}
class RejectedEvent extends Error {}

const validProvider = (value: unknown): value is Provider => value === 'dropbox' || value === 'google-drive'
const validRef = (value: unknown, provider: Provider): value is string =>
  typeof value === 'string' && value.length <= 512 &&
  (provider === 'dropbox' ? /^id:[a-zA-Z0-9_-]+$/.test(value) : /^[a-zA-Z0-9_-]+$/.test(value))
const validSender = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(value)
const validRevision = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 512
const origins = (env: Env, provider: Provider) => provider === 'dropbox' ? dropboxAllowedOrigins(env) : googleAllowedOrigins(env)
const secret = (env: Env, provider: Provider) =>
  provider === 'dropbox' ? env.DROPBOX_TOKEN_ENCRYPTION_KEY : env.GOOGLE_TOKEN_ENCRYPTION_KEY
const ticketKey = (env: Env, provider: Provider) => `rivolo-daily-event-v1:${provider}:${secret(env, provider)}`
const readOptional = async <T>(promise: Promise<Response>): Promise<T | null> => {
  const response = await promise
  if (response.ok) return await response.json() as T
  if (response.status === 404) return null
  if (response.status === 409 && (await response.clone().text()).includes('not_found')) return null
  throw response
}
const dropboxMetadata = (ref: string, authorization: string) => readOptional<DropboxEntry>(fetch(
  'https://api.dropboxapi.com/2/files/get_metadata', {
    method: 'POST', headers: { Authorization: authorization, 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: ref }),
  },
))
const driveMetadata = (ref: string, authorization: string) => readOptional<DriveEntry>(fetch(
  `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(ref)}?fields=id,name,mimeType,parents,headRevisionId,trashed,appProperties`,
  { headers: { Authorization: authorization } },
))
type FileNotice = { dayId: string; item: string; revision: string }
const resolveFolder = async (provider: Provider, ref: string, authorization: string) => {
  if (provider === 'dropbox') {
    const folder = await dropboxMetadata(ref, authorization)
    if (!folder) throw new Response(null, { status: 404 })
    if (folder['.tag'] !== 'folder' || !folder.path_lower || !validRef(folder.id, provider)) throw new RejectedEvent()
    const lookup = async (itemRef: string, dayId?: string): Promise<FileNotice | null> => {
      if (dayId) {
        const expectedPath = `${folder.path_lower}/${dayPath(dayId)}`
        const item = await dropboxMetadata(expectedPath, authorization)
        if (!item) return null
        if (item['.tag'] !== 'file' || !item.id || !item.rev || item.path_lower !== expectedPath) return null
        return { dayId, item: item.id, revision: item.rev }
      }
      const item = await dropboxMetadata(itemRef, authorization)
      if (!item) return null
      const parsedDay = item.path_lower?.split('/').at(-1)?.replace(/\.md$/, '')
      if (item['.tag'] !== 'file' || !validDay(parsedDay) || !item.rev || item.path_lower !==
        `${folder.path_lower}/${dayPath(parsedDay)}`) throw new RejectedEvent()
      return { dayId: parsedDay, item: item.id, revision: item.rev }
    }
    const sharedId = folder.sharing_info?.shared_folder_id ?? folder.shared_folder_id
    return { identity: sharedId ? `shared:${sharedId}` : folder.id, lookup }
  }
  const folder = await driveMetadata(ref, authorization)
  if (!folder || folder.trashed) throw new Response(null, { status: 404 })
  if (folder.mimeType !== 'application/vnd.google-apps.folder' || !folder.appProperties?.rivoloDailySource ||
      !validRef(folder.id, provider)) throw new RejectedEvent()
  const lookup = async (itemRef: string, requestedDayId?: string): Promise<FileNotice | null> => {
    const file = await driveMetadata(itemRef, authorization)
    // Google Drive deletes by setting trashed: true (HTTP 200). Treat missing
    // or trashed files as cloud absence, not invalid membership.
    if (!file || file.trashed) return null
    const fileDay = file.appProperties?.rivoloDay
    const dayId = requestedDayId ?? fileDay
    if (!validDay(dayId) || fileDay !== dayId || file.name !== `${dayId}.md` || !file.headRevisionId ||
        !file.parents?.includes(folder.id) || file.appProperties?.rivoloNotebook !== folder.id) {
      throw new RejectedEvent()
    }
    return { dayId, item: file.id, revision: file.headRevisionId }
  }
  return { identity: folder.id, lookup }
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const body = await request.json().catch(() => null) as EventRequest | null
  if (!body || !validProvider(body.provider) || !validRef(body.folder, body.provider) ||
      !validSender(body.sender) || !['subscribe', 'publish', 'invalidate'].includes(String(body.action))) {
    return jsonResponse({ message: 'Invalid daily sync event.' }, 400)
  }
  const provider = body.provider
  const invalid = validateMutationRequest(request, origins(env, provider))
  if (invalid) return jsonResponse({ message: invalid }, 403)
  if (!env.ONEDRIVE_EVENTS || !secret(env, provider)) return jsonResponse({ code: 'relay_unavailable' }, 503)
  const authorization = request.headers.get('Authorization')
  if (!authorization?.startsWith('Bearer ') || authorization.length > 16_384) return jsonResponse({ message: 'Provider authorization required.' }, 401)
  try {
    const notebook = await resolveFolder(provider, body.folder, authorization)
    const room = await roomName(`daily:${provider}:${notebook.identity}`)
    const channel = env.ONEDRIVE_EVENTS.get(env.ONEDRIVE_EVENTS.idFromName(room))
    if (body.action === 'subscribe') {
      await relayFetch(channel, '/health')
      const ticket = await encryptToken(JSON.stringify({ room, sender: body.sender, expires: Date.now() + 60_000 }), ticketKey(env, provider))
      return jsonResponse({ ticket })
    }
    const publish = (event: object) => relayFetch(channel, '/publish', { method: 'POST', body: JSON.stringify(event) })
    if (body.action === 'invalidate') {
      if (!validSender(body.revision)) return jsonResponse({ message: 'Invalid inventory event.' }, 400)
      return await publish({ type: 'inventory-invalidated', revision: body.revision, sender: body.sender })
    }
    if (!validRef(body.item, provider)) return jsonResponse({ message: 'A notebook day file is required.' }, 400)
    const requestedDay = validDay(body.dayId) && validRevision(body.revision) ? body.dayId : undefined
    const file = await notebook.lookup(body.item, requestedDay)
    if (file) {
      const contradicted = body.deleted === true
      return await publish({
        type: 'day-changed',
        ...file,
        sender: contradicted || body.revision !== file.revision ? '' : body.sender,
        ...(contradicted ? { force: true } : {}),
      })
    }
    if (requestedDay && validRevision(body.revision)) {
      return await publish({
        type: 'day-changed',
        dayId: requestedDay,
        revision: await missingDayRevision(requestedDay, body.item, body.revision),
        sender: body.deleted === true ? body.sender : '',
      })
    }
    // Cached publisher omitting dayId: announce inventory invalidation with a
    // hashed revision instead of echoing unverified item IDs.
    return await publish({
      type: 'inventory-invalidated',
      revision: await missingLegacyRevision(body.item),
      sender: '',
    })
  } catch (error) {
    if (error instanceof RejectedEvent) {
      return jsonResponse({ message: 'This file is outside the daily notebook.' }, 403)
    }
    const response = error instanceof Response ? error : null
    if (response?.status === 503 && response.headers.get('Content-Type')?.includes('application/json')) return response
    const status = response ? response.status : 503
    const retryAfter = response?.headers.get('Retry-After')
    return jsonResponse(
      { message: 'Could not verify access to the daily notebook.' },
      [401, 403, 404, 409, 429].includes(status) ? status : 503,
      retryAfter ? { 'Retry-After': retryAfter } : {},
    )
  }
}

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const url = new URL(request.url)
  const provider = url.searchParams.get('provider')
  const origin = request.headers.get('Origin')
  if (!validProvider(provider) || !origin || ![url.origin, ...origins(env, provider)].includes(origin)) return new Response(null, { status: 403 })
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response(null, { status: 426 })
  if (!env.ONEDRIVE_EVENTS || !secret(env, provider)) return new Response(null, { status: 503 })
  try {
    const ticket = url.searchParams.get('ticket') ?? ''
    if (ticket.length > 2048) return new Response(null, { status: 401 })
    const payload = JSON.parse(await decryptToken(ticket, ticketKey(env, provider)) ?? '') as { room: string; sender: string; expires: number }
    const now = Date.now()
    if (!/^[a-f0-9]{64}$/.test(payload.room) || !validSender(payload.sender) ||
        !Number.isFinite(payload.expires) || payload.expires < now || payload.expires > now + 60_000) return new Response(null, { status: 401 })
    return await relayFetch(env.ONEDRIVE_EVENTS.get(env.ONEDRIVE_EVENTS.idFromName(payload.room)), '/connect',
      { headers: { Upgrade: 'websocket', 'X-Sender': payload.sender } })
  } catch (error) {
    return error instanceof Response ? error : new Response(null, { status: 401 })
  }
}
