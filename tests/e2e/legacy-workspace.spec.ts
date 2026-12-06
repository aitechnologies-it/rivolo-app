import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'playwright/test'
import { readPersistedContent } from './helpers/persisted'

const day = '2026-11-15'
const originalNote = 'Existing Team notebook café\n[ ] keep this note'
const originalFolder = '/Legacy workspace fixture'

const legacySnapshot = () => {
  const directory = mkdtempSync(join(tmpdir(), 'rivolo-legacy-workspace-'))
  const path = join(directory, 'notebook.sqlite')
  try {
    const database = new DatabaseSync(path)
    try {
      database.exec(`
        CREATE TABLE days (
          day_id TEXT PRIMARY KEY, human_title TEXT NOT NULL, content_md TEXT NOT NULL,
          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        );
        CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      `)
      database.prepare('INSERT INTO days VALUES (?, ?, ?, 1, 1)').run(day, day, originalNote)
      const store = database.prepare('INSERT INTO settings VALUES (?, ?)')
      store.run('sync.state', JSON.stringify({ activeProvider: 'onedrive' }))
      store.run('onedrive.state', JSON.stringify({ filePath: originalFolder, connected: false }))
    } finally {
      database.close()
    }
    return Array.from(readFileSync(path))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

test('an existing notebook opens as Team and keeps its notes and provider binding', async ({ page, isMobile }) => {
  await page.route('**/__fixtures/legacy-notebook', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Legacy notebook fixture</title>' }),
  )
  await page.goto('/__fixtures/legacy-notebook')
  // Seed the old snapshot on the app origin before the workspace code runs.
  await page.evaluate((snapshot) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('keyval-store')
    open.onupgradeneeded = () => open.result.createObjectStore('keyval')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const database = open.result
      const transaction = database.transaction('keyval', 'readwrite')
      transaction.oncomplete = () => {
        database.close()
        resolve()
      }
      transaction.onabort = () => {
        database.close()
        reject(transaction.error)
      }
      transaction.objectStore('keyval').put(Uint8Array.from(snapshot), 'single-note-db')
    }
  }), legacySnapshot())

  await page.goto('/')
  const team = page.getByRole('button', { name: 'Change workspace · Team' })
  const note = page.getByText('Existing Team notebook café', { exact: true })
  await expect(team).toBeVisible()
  await expect(note).toBeVisible()
  await page.reload()
  await expect(team).toBeVisible()
  await expect(note).toBeVisible()
  const legacy = await readPersistedContent(page)
  expect(legacy.days).toEqual([{ day_id: day, content_md: originalNote }])
  expect(JSON.parse(legacy.settings['sync.state'])).toMatchObject({ activeProvider: 'onedrive' })
  expect(JSON.parse(legacy.settings['onedrive.state'])).toMatchObject({ filePath: originalFolder })

  await team.click()
  await page.getByRole('menuitemradio', { name: /^Personal/ }).click()
  await expect(note).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Skip for now. Start Today', exact: true })).toBeVisible()
  if (isMobile) {
    await expect(page.getByRole('banner').getByRole('button', { name: /^Change workspace/ })).toHaveCount(0)
    await page.getByRole('button', { name: 'Open Team', exact: true }).tap()
    await expect(team).toBeVisible()
    await expect(note).toBeVisible()
  } else {
    await expect(page.getByRole('button', { name: 'Change workspace · Personal' })).toBeVisible()
  }
})
