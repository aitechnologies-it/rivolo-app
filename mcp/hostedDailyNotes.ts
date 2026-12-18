import { createDropboxDailyRemote } from '../src/lib/dropboxDailyRemote'
import { createGoogleDriveDailyRemote } from '../src/lib/googleDriveDailyRemote'
import { createOneDriveDailyRemote, type OneDriveFile } from '../src/lib/oneDriveDailyRemote'
import {
  createOneDriveGraph,
  GraphConflict,
  GraphError,
  UndeferredUpload,
  type OneDriveGraphOptions,
} from '../src/lib/oneDriveGraphApi'
import { decodeNotebookDay, encodeNotebookDay, type DailyRemoteFile } from '../src/lib/notebookDays'
import { annotateLocalNotebook } from '../src/lib/oneDriveBlame'
import { addToDay, type AddToDayInput } from '../src/lib/noteWrites'
import { filterDays, sortDaysDescending, type Day, type DayFilterOptions } from '../src/lib/notesCore'
import { ProviderWriteNotAppliedError } from './providerWriteErrors.js'

type DailyFiles<File extends DailyRemoteFile> = {
  inventory(folder: string): Promise<Map<string, File>>
  stat(folder: string, dayId: string): Promise<File | null>
  download(file: File, dayId: string): Promise<string>
  prepareWrite(folder: string, dayId: string, file: File | null): Promise<(content: string, beforeCommit: () => Promise<void>) => Promise<File>>
  writeHosted?(folder: string, dayId: string, current: File | null, content: string): Promise<string>
  isConflict(error: unknown): boolean
}

export type HostedDailyReadOptions = DayFilterOptions & {
  includeBeforeDayId?: boolean
  maxFiles?: number
  concurrency?: number
}

type NotesOptions<File extends DailyRemoteFile> = {
  author?: string
  onCommitted?: (id: string, file: File) => Promise<void>
  // Last check before a note changes. Throwing stops the write.
  beforeCommit?: () => Promise<void>
  // The day existed when this write began and is gone now.
  onVanished?: () => never
}

function createNotes<File extends DailyRemoteFile>(
  remote: DailyFiles<File>,
  provider: string,
  folder: string,
  options: NotesOptions<File> = {},
) {
  const author = options.author ?? 'Agent'
  const source = { provider, folderId: folder, format: 'daily' }
  const readDay = async (file: File, id: string) => {
    const content = await remote.download(file, id)
    const day = decodeNotebookDay(content, id)
    const modified = Date.parse(file.modifiedAt ?? '')
    const timestamp = Number.isFinite(modified) ? modified : Date.parse(`${id}T00:00:00Z`)
    return { content, day: { ...day, createdAt: timestamp, updatedAt: timestamp } satisfies Day }
  }

  const loadNotes = async (range?: HostedDailyReadOptions) => {
    const days: Day[] = []
    const warnings: string[] = []
    let truncated = false
    let scannedThroughDayId: string | undefined
    if (range?.dateFrom && range.dateFrom === range.dateTo) {
      const file = await remote.stat(folder, range.dateFrom)
      if (file) days.push((await readDay(file, range.dateFrom)).day)
    } else {
      const matching = [...await remote.inventory(folder)]
        .filter(([id]) =>
          (!range?.dateFrom || id >= range.dateFrom) &&
          (!range?.dateTo || id <= range.dateTo) &&
          (!range?.beforeDayId || (range.includeBeforeDayId ? id <= range.beforeDayId : id < range.beforeDayId)),
        )
        .sort(([left], [right]) => right.localeCompare(left))
      const maxFiles = range?.maxFiles
      const files = maxFiles && matching.length > maxFiles ? matching.slice(0, maxFiles) : matching
      if (maxFiles && matching.length > maxFiles) {
        truncated = true
        scannedThroughDayId = files.at(-1)?.[0]
        warnings.push(
          `Read was limited to the ${maxFiles} most recent matching daily files to stay within request limits. Narrow with date_from and date_to for older notes.`,
        )
      }
      // Stay within the Worker's connection limit even for a cold notebook.
      const concurrency = Math.max(1, Math.min(range?.concurrency ?? 4, files.length))
      let next = 0
      await Promise.all(Array.from({ length: concurrency }, async () => {
        while (next < files.length) {
          const [id, file] = files[next++]
          days.push((await readDay(file, id)).day)
        }
      }))
    }
    const filterRange: DayFilterOptions | undefined = range?.includeBeforeDayId
      ? { ...range, beforeDayId: undefined }
      : range
    return {
      source,
      warnings,
      days: sortDaysDescending(filterDays(days, filterRange)),
      ...(truncated ? { truncated: true, scannedThroughDayId } : {}),
    }
  }

  const add = async (input: AddToDayInput) => {
    const id = input.day_id
    let previouslyExisted = false
    const preparationFailed = (error: unknown): never => {
      throw new ProviderWriteNotAppliedError(error instanceof Error ? error.message : 'Could not prepare the day.', { cause: error })
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const file = await remote.stat(folder, id).catch(preparationFailed)
      if (!file && previouslyExisted) options.onVanished?.()
      previouslyExisted ||= Boolean(file)
      let content: string
      let write: () => Promise<string>
      let mutation: ReturnType<typeof addToDay>
      try {
        const prior = file && await readDay(file, id)
        mutation = addToDay(prior ? [prior.day] : [], input)
        content = await annotateLocalNotebook(encodeNotebookDay(mutation.day), prior ? prior.content : '', author, mutation.day.updatedAt)
        const writeHosted = remote.writeHosted
        if (writeHosted) write = () => writeHosted(folder, id, file, content)
        else {
          const commit = await remote.prepareWrite(folder, id, file)
          write = async () => {
            const uploaded = await commit(content, options.beforeCommit ?? (async () => {}))
            await options.onCommitted?.(id, uploaded)
            return content
          }
        }
      } catch (error) {
        return preparationFailed(error)
      }
      try {
        const written = await write()
        if (written !== content) mutation.day = { ...mutation.day, ...decodeNotebookDay(written, id) }
        const { day, created, position, operation_id } = mutation
        return { day, created, position, operation_id, source, conflictRetries: attempt }
      } catch (error) {
        if (!remote.isConflict(error)) throw error
        if (attempt === 2) throw new ProviderWriteNotAppliedError('The day changed repeatedly. Retry the write.', { cause: error })
      }
    }
    throw new Error('Daily write could not finish.')
  }
  return { loadNotes, add }
}

export const createHostedDailyNotes = (provider: 'dropbox' | 'google-drive', folder: string,
  authorizedFetch: (url: string, init?: RequestInit) => Promise<Response>) => provider === 'dropbox'
  ? createNotes(createDropboxDailyRemote(authorizedFetch), provider, folder)
  : createNotes(createGoogleDriveDailyRemote(authorizedFetch), provider, folder)

const oneDriveFiles = (graph: OneDriveGraphOptions) => {
  const remote = createOneDriveDailyRemote(createOneDriveGraph(graph))
  return {
    ...remote,
    // Graph answers 404 for a missing day and for a missing notebook. Only the
    // first is an empty day.
    stat: async (targetFolder: string, dayId: string) => {
      const file = await remote.stat(targetFolder, dayId)
      if (!file) await remote.assertFolder(targetFolder)
      return file
    },
    prepareWrite: async (targetFolder: string, dayId: string, current: OneDriveFile | null) => {
      const write = await remote.prepareWrite(targetFolder, dayId, current)
      return async (content: string, beforeCommit: () => Promise<void>) => {
        let sent = false
        try {
          // The drive checks use a disposable file without notes.
          return await write(
            content,
            async () => {
              await beforeCommit()
              sent = true
            },
            async () => {},
          )
        } catch (error) {
          if (remote.isConflict(error)) throw error
          // The day was deleted or moved after it was read.
          if (current && error instanceof GraphError && error.status === 404) {
            throw new GraphConflict(undefined, 404)
          }
          // Only a commit that may have reached the drive leaves the outcome
          // open. A refusal, or any earlier failure, changed nothing.
          const untouched = sent
            ? error instanceof GraphError && error.status < 500 && error.status !== 408
            : !(error instanceof UndeferredUpload && error.created)
          if (!untouched) throw error
          throw new ProviderWriteNotAppliedError(
            error instanceof Error ? error.message : 'OneDrive did not save the day.',
            { cause: error },
          )
        }
      }
    },
  }
}

export const createHostedOneDriveNotes = (
  folder: string,
  graph: OneDriveGraphOptions,
  author: string,
  onCommitted: (id: string, file: DailyRemoteFile) => Promise<void>,
  beforeCommit?: () => Promise<void>,
) => createNotes(oneDriveFiles(graph), 'onedrive', folder, {
  author,
  onCommitted,
  beforeCommit,
  // Keep the operation reserved so replay cannot recreate the deleted day.
  onVanished: () => {
    throw new Error('OneDrive deleted or moved this day while the agent was writing. Check the notebook before starting a new operation.')
  },
})
