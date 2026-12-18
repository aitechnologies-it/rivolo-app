# Backport sync, editing, OneDrive, relay, and Agent Access hardening from `diegobit/rivolo-app`

Date: 18 December 2026. Baseline: `origin/dev` at `c576beb` (branch `t3/sync-thread-changes-plan`).
Source thread: [Sync optimizations also in diegobit rivolo!](t3-thread://v2/858ccc59-842b-45c5-86b1-911d4487a1ac/39bdde79-daab-4e06-8b19-a24ee8d227e8) (`diegobit/rivolo-app` PRs `#110`, `#111`, `#112`, `#113`, `#114`, commits through `7439594`).

## 1. Context & Goal

In the source thread, AIT's daily sync optimizations, OneDrive sync, live updates, and OneDrive Agent Access were ported to `diegobit/rivolo-app` across PRs `#110`–`#114`. Fourteen-plus independent review rounds and Chromium/WebKit stress runs uncovered concrete data-loss, workspace-isolation, relay, Agent Access authorization/consent, and E2E CI reliability bugs.

Every item below was verified directly against `aitechnologies-it/rivolo-app` at `c576beb` and confirmed applicable here. The goal is to backport all applicable fixes and regression tests cleanly in **six ordered PRs against `dev`** (PR 0, PR 1, PR 2, PR 3, PR 4a, PR 4b), while preserving AIT-specific architecture (fixed Personal/Team workspaces, `oneDriveMigration.ts` legacy single-file migration, `alsoConnect` OneDrive onboarding, `workers/onedrive-events`, no OneDrive idle interval polling, and permanently enabled OneDrive Agent Access).

## 2. Scope, Provider Matrix & Deployment Impact

Per `AGENTS.md`, each PR is classified by provider scope and deployment surface:

| PR | Area | Provider scope | Deploy impact & order |
| --- | --- | --- | --- |
| **PR 0** | E2E fixture server HTTP/1 socket close | Test infrastructure only (all providers) | None (CI/test only) |
| **PR 1** | Editor save queue, append-path audit, 3-way merge alignment, cursor preservation, scroll restore | **All 3 providers** (shared editor, SQLite draft queue, `oneDriveMerge.ts` used by `dailySync.ts` and `googleDriveDailyRemote.ts`) | **Pages + MCP Worker** (`mcp/hostedDailyNotes.ts:2` imports `googleDriveDailyRemote.ts:4`, which imports `oneDriveMerge.ts`) |
| **PR 2** | `keepDevice` lifecycle, Settings recovery buttons, first-sync attribution, PR `#110` tests; OneDrive durability, target/folder guards, OAuth generation + activation + onboarding setup guards, personal deferred-write probe, folder-move/migration/expired-auth workspace isolation | **Shared (all 3 daily providers):** `keepDevice`, Settings recovery, first-sync attribution (AIT runs `annotateLocalNotebook` + `mergeOneDriveNotebooksWithAuthors` for all 3 providers), PR `#110` tests.<br>**OneDrive-specific:** `durablePending`, `assertTargetInDatabase`, `assertNotebookFolder`, OAuth `targetGeneration` + `workspaceSetup` + callback activation guard, personal deferred-write probe, folder ancestry/move isolation | **Pages + MCP Worker** (hosted MCP Worker imports shared Graph/OneDrive code and gains `assertNotebookFolder`) |
| **PR 3** | Full per-day relay protocol (uploads + deletions + Google Drive trash / Dropbox `not_found` + hashed missing-day notices), shared OneDrive room identity with hosted MCP, Worker per-day dedupe & invalidation reset, browser dedupe removal, retry backoff + `Retry-After` forwarding, periodic full-sync scheduling, `README.md` relay docs | **All 3 providers** (shared `dailySync.ts`, `oneDriveEvents.ts`, `useAutoSync.ts`, both daily-events Functions, `workers/onedrive-events`, `mcp/remoteServer.ts` OneDrive publisher) | **Deploy `workers/onedrive-events` BEFORE Pages + MCP Worker** in each environment (`dev` and `main`, per `README.md:224`) |
| **PR 4a** | Agent Access explicit workspace opt-in, stale Retry fix, first-run onboarding consent bindings + pre-commit revalidation | **All 3 providers** (Settings UI & onboarding consent flow) | Pages only (UI screenshots required; deploy before PR 4b so active clients send `accountId`) |
| **PR 4b** | OneDrive `accountId` fail-closed verification (with pre-upgrade stage rejection), case-insensitive cross-account duplicate OneDrive folder rejection, OneDrive hosted MCP write commit guard & ambiguous-write classification | **OneDrive-specific** (matching `387361a`/`340c177`; Dropbox/Google Drive hosted commit guards tracked separately) | **Pages + MCP Worker** (deploy after PR 4a UI sends `accountId`) |

*Note on OAuth stale-sign-in scope:* PR 2 keeps `targetGeneration` OAuth completion checks OneDrive-specific (matching `OneDriveState`). Adding equivalent generation counters to `DropboxState` and `GoogleDriveState` is tracked as a separate follow-up.

## 3. Explicitly Excluded from Source Thread

- **Core OneDrive sync, line attribution, live-updates scaffolding, and OneDrive MCP implementation** — already live in AIT (originally ported *from* AIT to `diegobit`).
- **`ONEDRIVE_AGENT_ACCESS` feature-flag gating** (`allowOneDrive` in `functions/api/mcp/setup/commit.ts`, `functions/_lib/mcpConnections.ts`, `functions/_lib/oneDriveOAuth.ts`) — AIT has OneDrive Agent Access permanently enabled when OneDrive OAuth is configured.
- **`workers/daily-events` rename & D1 migration `0007`** — AIT keeps `workers/onedrive-events` (which also serves legacy single-file events and `/migration/*` leases) and already has its own D1 schema.
- **`diegobit`'s customizable workspace model** (including `cb2fdee`'s deleted-workspace OAuth test, which does not directly apply to AIT's fixed Personal/Team workspaces) and `docs/20261216-sync-*.md` plan files.
- **Already-covered Dropbox profile mismatch test** — `src/lib/dropboxAuth.test.ts:6` in AIT already covers mismatched Dropbox profile identity.
- **Later `diegobit` PRs `#115`–`#118`** (outside thread `39bdde79-daab-4e06-8b19-a24ee8d227e8`).

---

## 4. Detailed PR Breakdown

### PR 0 — Close HTTP/1 fixture responses in `scripts/serve-e2e.mjs`

**Reference commit (`diegobit/rivolo-app`):** `b2e072c` (PR `#114`).

- **Problem verified in AIT (`scripts/serve-e2e.mjs:264-267`):** Playwright's HTTP/1 API client can reuse an idle keep-alive socket just as the fixture server closes it during long UI steps, producing intermittent `socket hang up` failures in CI.
- **Change:** In `scripts/serve-e2e.mjs` `handle`, set `if (req.httpVersionMajor === 1) res.shouldKeepAlive = false` for `/api/`, `/__fixtures/`, and `/mcp` routes, preserving HTTP/2 behavior and leaving production code untouched.
- **Verification:** Confirm no production files changed; run `npm run build` + `npm run lint` + repeated two-worker mobile WebKit Agent Access runs (matching CI) with zero retries, plus full `npm run test:e2e:built` across Chromium and WebKit.

---

### PR 1 — Editor save queue, 3-way merge, cursor preservation & scroll restore

**Reference commits (`diegobit/rivolo-app`):** `f76fa9f` (editor/db/merge hunks) + `ecd4eb4` (scroll restore).

#### Problems verified in AIT (`c576beb`)
1. **Lost edits on reconnect / checkpoint race** (`src/lib/dayRepository.ts:268-291`, `src/store/useDaysStore.ts:338-349`): When a sync checkpoint or page-hide flushes a draft before `saveDay` runs, `saveDay` returns `null`, causing `useDaySaveQueue` to exit before `onAutoPush()`. Text remains in the editor but never uploads (reproduced on mobile WebKit). Conversely, when a save finishes while newer typing is queued, `useDaysStore.updateDayContent` can overwrite the store with stale text.
2. **Collaborator line permanently overwritten when typing before editor refreshes** (`src/lib/db.ts:650-715`, `src/lib/dayRepository.ts:125-158`, `src/routes/timeline/useDaySaveQueue.ts:73-178`, `src/routes/Timeline.tsx:1337-1396,1589,1604,2133`): Pending drafts do not record what the editor showed when typing began (`editorBaseMd`), so a draft committed after a remote pull reached SQLite overwrites the collaborator's change and uploads the overwrite.
3. **Independent append paths race with pulled rows** (`src/lib/dayRepository.ts:341`, called by Timeline chat insertion and `useDaysStore.appendToToday`): Read-then-save sequences outside the debounced editor queue can race with a concurrent pull unless merged atomically against the latest stored row inside `runAtomicDatabaseMutation`.
4. **CodeMirror wrapper buffering & cursor jump** (`src/components/timeline/DayEditorCard.tsx:439-450`): `@uiw/react-codemirror` defers prop updates while typing and applies them later over newer typing, or moves the cursor onto the wrong line when remote lines insert above/below.
5. **3-way merge drops added lines adjacent to concurrent edits** (`src/lib/oneDriveMerge.ts:5-71`): Raw LCS-only pairing drops collaborator lines added next to a concurrently edited line and mishandles similar checklist (`[ ]` / `[x]`) and numbered-list items.
6. **Workspace scroll restoration snaps to top** (`src/routes/Timeline.tsx:1464-1470`): Double `requestAnimationFrame` runs before CodeMirror editors mount and expand page height, clamping `window.scrollBy` near the top.

#### Planned changes
- Add `src/lib/lineAlignment.ts` (scored DP line alignment with `COMPARISON_BUDGET`, `keepInPlace`, code-point `trimEndMarks` to prevent punctuation-run backtracking regressions in the new algorithm, non-BMP safety, and `expected` cross-side edit hints).
- Update `src/lib/oneDriveMerge.ts` (`changes` / `mergeUnits`) to use `alignLines` while keeping AIT's existing exports and keeping exact-line attribution matching in `src/lib/oneDriveBlame.ts` intact.
- Add `src/lib/editor/externalText.ts` (`showText` minimal-diff CodeMirror transaction + aligned-line cursor clamping) and wrap `<CodeMirror>` in `NoteEditor` inside `src/components/timeline/DayEditorCard.tsx`, passing `(value, previousValue)` to `onChange`.
- Thread `editorBase` through `Timeline.tsx` (`handleEditorChange`, blur/create/today-append/search-todo saves) → `useDaySaveQueue.ts` → `db.ts` (`editorBaseMd`/`editorContentMd`, `mergeDraftIntoStoredDay`, `refreshPendingDayDraft`, journal validation/recovery) → `dayRepository.ts` (`refreshPendingDayDraft`, `saveDay` returning `result.day` when already flushed and no newer pending draft, recovery matching `editorBaseMd`).
- Audit and harden independent append paths (`dayRepository.ts:341`, Timeline chat insertion, `useDaysStore.appendToToday`) so they read and append inside a single atomic mutation rather than racing with a pulled row.
- Confirm `AllWorkspacesTimeline.tsx` remains read-only (no editor plumbing needed; keep display/navigation coverage).
- Guard `useDaysStore.ts:338-349` (`updateDayContent`) against clobbering newer pending or latest draft generations.
- Update `src/routes/Timeline.tsx:1464-1470` to retry scroll restoration up to 30 animation frames while editors mount, stopping immediately if `window.scrollY !== expectedY`.

#### Tests & Verification (PR 1)
- Unit/integration tests (real SQLite/IndexedDB per `tests/AGENTS.md`, each naming its failure & primary owner):
  - `src/lib/oneDriveMerge.test.ts` & `src/lib/oneDriveBlame.test.ts`: adjacent added line, checklist/numbered-list similarity, reordered list items, non-BMP letters, deletion beside an edit, bounded large rewrites, long punctuation run, lost-upload retry idempotency, and exact-line attribution preservation in `oneDriveBlame.ts`.
  - `src/lib/editor/externalText.test.ts`: cursor stays on its line when lines insert above/below.
  - `src/lib/dbPersistence.test.ts` & `src/lib/dayRepository.test.ts`: draft merge into updated SQLite row, `editorBaseMd` recovery, atomic append vs. concurrent pull, date moves, and pending-draft deletion.
  - `src/routes/timeline/useDaySaveQueue.integration.test.tsx` & `src/components/timeline/DayEditorCard.integration.test.tsx`.
- Runtime & browser verification:
  - Run `npm run test:mcp-runtime` (because `mcp/hostedDailyNotes.ts` → `googleDriveDailyRemote.ts` imports `oneDriveMerge.ts`).
  - Built-app browser journeys (`npm run test:e2e:built`, Chromium desktop + WebKit mobile): concurrent remote update + local typing including `f76fa9f`'s typing-while-IndexedDB-save-completes test (verifying no transient visible rollback and no lost cloud upload), repeated runs of workspace scroll restoration, and read-only `AllWorkspacesTimeline` navigation.
- GUI deliverables: desktop & narrow mobile verification and before/after screenshots on `pr-assets/<branch>` + Cloudflare preview URL.
- Deployment note: deploy **Pages + MCP Worker** on `dev` so hosted Google Drive daily merges stay aligned with the browser (and repeat when promoting to `main`).
- Known non-blocking limitation carried forward: the rare duplicate-line retry scenario documented in `diegobit` PR `#112` remains out of scope.

---

### PR 2 — Sync recovery (`keepDevice`), attribution & OneDrive durability/isolation hardening

**Reference commits (`diegobit/rivolo-app`):** `cb2fdee`, `69140c6` (PR `#110`), `26e0513`, `0337b43`, `0935d3e` (PR `#111`).

#### Problems verified in AIT (`c576beb`)
1. **Incomplete "Keep this device" lifecycle (all 3 daily providers)** (`src/lib/dailySync.ts:125,261-364`, `src/lib/dailySyncState.ts`): Forced push does not atomically mark `keepDevice: true` before uploading, does not exclude unfinished `keepDevice` days from `skipDirty` recovery, and loops on forced-push conflicts instead of requiring a fresh choice.
2. **Settings recovery buttons hidden on partial push or quiet workspace failure (all 3 daily providers)** (`src/routes/settings/useSyncProviderActions.ts:164-169,228-237`).
3. **First sync overwrites collaborator attribution (all 3 daily providers in AIT)** (`src/lib/oneDriveMerge.ts:116-119`).
4. **Missing PR `#110` cross-provider parity regression tests** (`src/lib/cloudDailyNotebook.test.ts`, `src/lib/googleDrive.test.ts`, `src/lib/syncAuth.test.ts`).
5. **Missing OneDrive durability and folder/target guards** (`src/lib/oneDriveDailySync.ts:24`, `src/lib/oneDriveDailyState.ts:21`, `src/lib/oneDriveGraphApi.ts`, `mcp/hostedDailyNotes.ts`):
   - `oneDriveDailySync.ts` does not enable `durablePending: true`.
   - `oneDriveDailyState.ts:assertTargetInDatabase` does not check `sync.state.activeProvider`.
   - Missing `assertNotebookFolder` before inventory, parent creation, and hosted MCP missing-day reads.
6. **Stale OneDrive OAuth sign-in, unconditional callback activation & multi-workspace setup race** (`src/lib/oneDriveAuth.ts:19-25,99-202`, `src/lib/workspaceSetup.ts:66`, `src/routes/OneDriveCallback.tsx:41`):
   - `OneDriveOAuthSession` has no `targetGeneration`.
   - `OneDriveCallback.tsx:41` unconditionally activates OneDrive before `finishOneDriveSetup` without revalidating active-provider state or checking for external changes during exchange or `/me`.
   - `workspaceSetup.ts` does not snapshot target generations or active-provider state for every requested workspace before redirect or revalidate in `finishOneDriveSetup`.
7. **Personal OneDrive deferred uploads lack precondition verification & early-commit probe cleanup** (`src/lib/oneDriveGraphApi.ts:242-280`, `src/lib/oneDriveDailyRemote.ts`, `src/lib/oneDriveDailySync.ts`).
8. **OneDrive folder-move, migration, case-sensitivity & expired-credential workspace isolation gaps** (`src/lib/oneDriveState.ts`, `src/lib/oneDriveMigration.ts:84-102,190,362`, `src/lib/oneDriveDailySync.ts`, `src/lib/workspaceProviders.ts:72`, `src/lib/workspaceRuntime.ts:380,430`):
   - `prepareOneDriveNotebook` fast path (`:362`) skips ancestry rechecks before reads/pulls.
   - `migrateOneDriveFile` (`:190`) captures destination ancestry only once and bypasses the daily driver.
   - `folderAncestors?: string[]` is cleared on path change/disconnect, allowing expired peer credentials to let a rejected nested folder pass validation.
   - `workspaceRuntime.ts:overlaps` (`:380`) compares OneDrive IDs case-sensitively.
   - `oneDriveDailySync.ts` does not recheck folder ancestry or run `assertWorkspaceSyncGate` in `beforeCommit`.

#### Planned changes & AIT-specific adaptations
- **Full `keepDevice` lifecycle (all 3 daily providers):**
  - Add `keepDevice?: true`, `freshDailyState`, and atomic durable `markKeepDevice` in `src/lib/dailySyncState.ts`.
  - In `src/lib/dailySync.ts`: atomically persist `keepDevice: true` for all selected days before the first forced-push upload; preserve `keepDevice` through errors; exclude `keepDevice` days from `skipDirty` recovery; clear `keepDevice` on successful checkpoint or safe no-op; on ordinary sync, throw an explicit unresolved-choice error if `keepDevice` is pending and cloud differs (handling changed cloud deletions and recovered pending uploads); stop on forced-push / force-delete conflict instead of looping; pass `remoteText` as attribution baseline when force-pushing without a shared baseline; ensure explicit Force pull clears/resolves `keepDevice`.
  - In `src/routes/settings/useSyncProviderActions.ts`: add `offerBothCopies()` and invoke it on quiet daily failures and partial pushes with `attention`.
- **First-sync attribution (all 3 daily providers):**
  - In `src/lib/oneDriveMerge.ts:116-119`: insert `if (ours === theirs && remoteAuthors.has(id)) { authors.set(id, remoteAuthors.get(id)!); return ours }` *before* the `!remoteAuthors.has(id)` synthesis branch.
- **OneDrive durability & target/folder guards:**
  - Set `durablePending: true` in `src/lib/oneDriveDailySync.ts:24`.
  - Update `assertTargetInDatabase` (`src/lib/oneDriveDailyState.ts:21`) to also assert `sync.state.activeProvider === 'onedrive'`.
  - Port `assertNotebookFolder` in `src/lib/oneDriveGraphApi.ts` and call it before inventory, parent creation, and hosted MCP missing-day reads (`mcp/hostedDailyNotes.ts`), while preserving AIT's existing missing-folder deletion protection.
  - Explicitly wrap `prepareWrite` and `remove` in `src/lib/oneDriveDailySync.ts` so `beforeProbe` is passed cleanly to `uploadDay` without colliding with `dailySync.ts`'s 3rd `write(...)` argument (`rememberUpload`).
- **OneDrive OAuth, callback activation & `workspaceSetup` generation guards:**
  - Capture `targetGeneration` (and active-provider snapshot) *before* async `/api/onedrive/config` work in `src/lib/oneDriveAuth.ts`; verify session workspace ownership; reject missing generations; revalidate before `/api/onedrive/exchange` and again after Graph `/me` before calling `setToken` or `updateOneDriveState` (preserving `alsoConnect`, `beforeRedirect`, and StrictMode callback deduplication).
  - Guard `OneDriveCallback.tsx:41` (`setActiveProviderId('onedrive')`) by revalidating the initiating workspace's active-provider state and generation immediately before activation — distinguishing the expected generation increment produced by this sign-in from external changes during exchange or `/me`.
  - Snapshot generations and active-provider state for every requested workspace in `src/lib/workspaceSetup.ts:66`; revalidate before exchange and again in `finishOneDriveSetup`.
  - Document and test the `functions/api/onedrive/exchange.ts:43` boundary: occupied secondary cookies are protected at request time, while a stale initiating response can still install cookies before client rejection (covered alongside account-mismatch recovery).
- **Personal OneDrive deferred conditional-write probe:**
  - Port `UndeferredUpload`, `deferredUpload`, `verifyDeferredConditions` (with random-name probe ownership and cleanup), and separate `beforeCommit` vs. `beforeProbe` guards into `src/lib/oneDriveGraphApi.ts`, `src/lib/oneDriveDailyRemote.ts`, and `src/lib/oneDriveDailySync.ts`.
- **OneDrive folder ancestry, reads, migration & case-insensitive isolation:**
  - In `src/lib/oneDriveState.ts`: add `folderAncestry: Record<string, string[]>`, `knownAncestors(state, folderId)`, and `saveOneDriveAncestors(folderId, { ancestors, complete })` (root-confirmed replacement vs. partial-chain union; persist rejected candidates; do not wipe `folderAncestry` on path change or disconnect in `oneDrive.ts:62`). Maintain backward compatibility by seeding `knownAncestors` from legacy `folderAncestors` when `folderAncestry` lacks an entry, and keeping the `folderAncestors === undefined` backfill path working.
  - In `src/lib/oneDriveMigration.ts`: add internal lock-safe `readAncestryLocked` + exported `recheckOneDriveFolder(maxAge = 0)` and cross-account peer registry (`setOneDrivePeers`, `BLOCKED_RECHECK_MS = 10_000`). Call fresh ancestry checks:
    1. on `prepareOneDriveNotebook`'s already-bound fast path (`:362`) before any read/pull;
    2. inside `migrateOneDriveFile` (`:190`) before transfers, permission changes, uploads, deletes, and finalization — calling `readAncestryLocked` under the existing `bindFolder` lock (never re-acquiring `runFolderBinding`);
    3. inside `oneDriveDailySync.ts` `beforeCommit` (paired with `assertWorkspaceSyncGate`; `beforeProbe` runs the gate without re-reading ancestry).
  - In `src/lib/workspaceProviders.ts`: expose `oneDriveGraph` and `recheckOneDriveFolder` on both bound and `legacyProviders` and register `setOneDrivePeers`.
  - In `src/lib/workspaceRuntime.ts`: make ID/ancestor comparisons in `overlaps` (`:380`) case-insensitive for OneDrive IDs; add `BLOCKED_RECHECK_MS` re-check on blocked OneDrive workspaces in `assertDistinctNotebook` (`:430`), **explicitly skipping the recheck whenever `candidate` is supplied** (`if (candidate || await sync.getActiveProviderId() !== 'onedrive') throw error`) to prevent indirect `runFolderBinding` lock reentry from `workspaceProviders.ts:72`.
- **PR `#110` parity tests:** port missing cross-provider tests into `src/lib/cloudDailyNotebook.test.ts`, `src/lib/googleDrive.test.ts`, and `src/lib/syncAuth.test.ts`.

#### Tests & Verification (PR 2)
- Update `src/test/oneDriveGraphFixture.ts:97` for disposable deferred upload probes, and reconcile request-count/persistence assertions in `src/lib/oneDriveSyncAudit.test.ts` (recording any replaced assertions per `tests/AGENTS.md`).
- Unit/protocol tests:
  - `keepDevice` full lifecycle across **all 3 daily providers** (interrupted multi-day pass, changed cloud deletion, recovered pending upload, force-delete conflict, `skipDirty` exclusion, subsequent Force pull).
  - First-sync attribution across **all 3 daily providers** (`oneDriveMerge.test.ts` / `cloudDailyNotebook.test.ts`).
  - `durablePending` restart recovery after lost Graph commit reply; `assertTargetInDatabase` provider switch rejection; `assertNotebookFolder` (including hosted MCP missing-day read).
  - `oneDriveAuth.test.ts`, `OneDriveCallback` activation guard & `workspaceSetup` tests (stale generation before/after config & `/me`, external active-provider change before activation, missing generation, `alsoConnect` / secondary workspace changes, StrictMode dedupe, stale cookie boundary).
  - `oneDrive.test.ts` (personal deferred probe, early 200/201 cleanup) & `oneDriveWorkspaceCheck.test.ts` (moved folder caught on fast-path pull, moved folder caught during `migrateOneDriveFile` without lock reentry/deadlock, mid-upload move, expired peer credentials, rejected candidate persisted across sign-in/alternate link, case-insensitive ID overlap, move-out unblock, candidate-supplied skip of blocked recheck, legacy `folderAncestors` compatibility).
  - `useSyncProviderActions.test.ts`, `cloudDailyNotebook.test.ts`, `googleDrive.test.ts`, `syncAuth.test.ts`.
- Run `npm test`, `npm run test:mcp-runtime`, `npm run lint`, `npm run build`, and `npm run test:e2e:built`. Verify Settings recovery buttons on desktop + narrow mobile in Rivolo & AIT identities (screenshots on `pr-assets/<branch>` + Cloudflare preview URL).
- Deployment note: deploy both **Pages** and **MCP Worker** on `dev` (shared Graph/OneDrive code). Real personal & business Microsoft account verification remains a manual post-dev gate.

---

### PR 3 — Live-updates relay protocol, scheduling & Worker hardening

**Reference commits (`diegobit/rivolo-app`):** `4df2cf4`, `50d3284`, `f76fa9f` (relay/outbox/auto-sync/worker hunks).

#### Problems verified in AIT (`c576beb`)
1. **Deletions, Google Drive trash & restored days fail or get silently suppressed** (`src/lib/dailySync.ts:215`, `functions/api/sync/daily-events.ts:69,109`, `functions/api/onedrive/daily-events.ts:38`, `workers/onedrive-events/index.ts:54-65`, `src/lib/oneDriveEvents.ts:170,231,267`):
   - `dailySync.ts` announces deletions as `inventory-invalidated`.
   - Google Drive deletes by setting `trashed: true` (HTTP 200), which `functions/api/sync/daily-events.ts:69` converts to `null` and rejects with `403`, causing `oneDriveEvents.ts:267` to permanently drop the deletion notice.
   - Missing files on 404/409 echo raw client `body.item` into DO storage/broadcasts and leave per-day dedupe untouched.
   - Browser-side `dailyRevisions` dedupe (`oneDriveEvents.ts:170`) suppresses a day restored at its original revision after self-deletion (because the Worker excludes the sender from its own deletion notice) or after `inventory-invalidated` / outbox collapse.
2. **New uploads cancel `Retry-After` / backoff & `sync/daily-events.ts` drops `Retry-After`** (`src/lib/oneDriveEvents.ts:43-47,244-255`, `functions/api/sync/daily-events.ts:113`): Pending retry timers are cleared on every upload and are not scoped per notebook target; `functions/api/sync/daily-events.ts` omits `Retry-After` forwarding.
3. **Frequent live updates starve periodic full sync** (`src/components/app-shell/useAutoSync.ts:106-108,168-170`): Every `remote-event` bumps `lastAutoSyncAt`, and coalesced `queued` runs skip full checks. Meanwhile, `useAutoSync.ts:280-281` and `README.md:192` deliberately exclude OneDrive from idle interval polling.

#### Planned changes
- **Provider-specific absence vs. invalid membership & full per-day protocol:**
  - Carry validated `dayId`, deletion intent (`deleted?: boolean`), and `revision` through `dailySync.ts` (restoring announcements for uploads and deletions whose replies were lost), the durable outbox (preserving bounded outbox & acknowledgement guarantees from `50d3284`), and both `functions/api/sync/daily-events.ts` and `functions/api/onedrive/daily-events.ts`.
  - Distinguish cloud absence (`null`) from invalid membership (`403 RejectedEvent`) per provider (matching `diegobit`'s `functions/_lib/dailyNotebook.ts`):
    - **OneDrive:** look up `${canonical}:/${dayPath(dayId)}` through the verified notebook folder (returns `null` on 404; canonical folder identity lowercased).
    - **Dropbox:** look up `${root.path_lower}/${dayPath(dayId)}` through the verified notebook folder (returns `null` on 404 or 409 containing `not_found`).
    - **Google Drive:** look up `item` by ID; return `null` when missing (404) **or** `day.trashed === true`; reject with `403` only for active files whose `name`, `parents`, `rivoloNotebook`, or `rivoloDay` do not match the verified notebook and `dayId`.
  - **Shared OneDrive room identity between Pages & hosted MCP:** Extract and share the OneDrive daily room-name derivation (lowercasing the canonical folder address) between `functions/api/onedrive/daily-events.ts:20` and `mcp/remoteServer.ts:406` (`publishOneDriveDay`), while preserving existing `/migration/*` and legacy single-file room namespaces unchanged. During deployment, existing subscribers on mixed-case folders stay connected to the old room briefly until their 10-minute WebSocket lease expires or they reconnect/foreground, at which point they subscribe to the normalized room and catch up via the `ready` pull.
  - When a verified day is absent (`null`), publish a `day-changed` notice **without** unverified `item` IDs using `revision: missing:<sha256(JSON.stringify([dayId, item, revision]))>` (and `sender: body.deleted === true ? sender : ''`).
  - **Contradicted delayed deletion:** When `body.deleted === true` resolves to a live file (e.g., deletion publication was delayed by backoff while another device restored the file at its original revision A), the verified cloud state contradicts the caller's queued deletion intent. Ensure the deleting device still receives a reconciliation signal even if the Worker's `latest:<dayId>` already equals A (e.g., mark the event as contradicted / bypass dedupe for the contradiction so the deleting sender pulls the restored day, or return a reconciliation signal to the caller).
- **Mixed-version client compatibility (during Pages rollout):**
  - **Cached publishers omitting `dayId`** (`oneDriveEvents.ts:231`): when `body.dayId` is omitted and `body.item` is provided, fall back to resolving `dayId` from the live file metadata; if that file is missing or trashed (so no verified `dayId` is available), publish `inventory-invalidated` with a hashed revision `missing:<sha256(body.item)>` (never echoing raw `body.item`).
  - **Worker invalidation of per-day dedupe history (`workers/onedrive-events/index.ts`):**
    - Key `day-changed` dedupe on `latest:${event.dayId ?? event.item?.toLowerCase() ?? event.type}` storing `JSON.stringify([event.item?.toLowerCase() ?? null, event.revision])` (preserving legacy single-file events and `/migration/*` leases untouched).
    - When `inventory-invalidated` is published (from legacy clients or bounded-outbox collapse), **delete all `latest:*` keys in the room's Durable Object storage** before broadcasting so a subsequent restoration at a previously seen revision is never suppressed.
  - **Browser subscriber (`src/lib/oneDriveEvents.ts`):**
    - Accept `day-changed` events with validated `dayId` even when `item` is omitted (missing-day notices).
    - **Remove the browser `dailyRevisions` dedupe map** (matching `diegobit`'s `liveUpdates.ts:161`), relying on Worker dedupe + `dailySync`'s fast same-revision check (`sameRevision` no-op). This eliminates self-deletion suppression (when the Worker excludes the sender and another device restores the original revision) and stale browser dedupe across `inventory-invalidated` / outbox collapse.
    - *Documented mixed-subscriber behavior:* pre-reload cached tabs (`oneDriveEvents.ts:173`) ignore `day-changed` notices without `item` and catch up via foreground/periodic/reconnect sync until they reload to the new bundle.
- **Retry backoff, `Retry-After` & per-notebook scoping:**
  - Forward `Retry-After` headers from `functions/api/sync/daily-events.ts:113` (matching `onedrive/daily-events.ts:47`).
  - In `src/lib/oneDriveEvents.ts`: do not clear a pending `dailyRetry` (or legacy `retryTimer`) when new uploads arrive; flush immediately only on timer expiry or `online`/resume (`flushNow`); scope retry timers and failure counters to the active notebook target key so retiring/switching a target cannot block its replacement.
- **Auto-sync scheduling (`src/components/app-shell/useAutoSync.ts`) & docs (`README.md:192`):**
  - Track `lastFullPull = useRef({ at: 0 })` (replaced on workspace/provider/target/connected change) so Dropbox and Google Drive periodic full checks are never starved by continuous `remote-event` pulls or `queued` coalescing.
  - Preserve AIT's deliberate exclusion of OneDrive from idle interval polling (`:281`), `noteFullCheck`, hidden-workspace freshness, failed-push retries, and target isolation.
  - **OneDrive rule (confirmed):** keep OneDrive free of idle interval timers, while promoting an overdue `remote-event`/`queued` pass (`now - lastFullPull.at >= AUTO_SYNC_INTERVAL_MS`) to a full check.
  - Update `README.md:192` relay documentation to reflect hashed missing-day notices and per-day deletion/restoration behavior.

#### Tests & Verification (PR 3)
- Extend `scripts/check-onedrive-events-runtime.mjs:32` to exercise the real `workers/onedrive-events` Durable Object through:
  - **upload → delete → restore at original revision → delete again** (including duplicate delivery and another day with the same revision);
  - **delayed deletion after restoration:** Worker remembers rev A → device deletes & checkpoints while relay is backed off → another device restores at rev A → delayed deletion publisher resolves live file A → deleting device receives a reconciliation signal and pulls A;
  - `inventory-invalidated` / outbox-collapse clearing `latest:*` before a restore at an old revision;
  - legacy single-file events and `/migration/*` leases.
  - Run `npm run test:events-runtime` and `npm run test:mcp-runtime`.
- Unit tests:
  - `src/test/mcpWorkspaceRemoteServer.test.ts:438`: mixed-case OneDrive folder address verifies the hosted MCP publisher and Pages subscriber resolve to the exact same Durable Object room.
  - `src/lib/oneDriveEvents.test.ts` & `src/lib/oneDriveEventsAudit.test.ts`: retry delay honored across new uploads, flushed on `online`, target-scoped retry isolation, self-deletion followed by another device restoring original revision (verifying browser does not suppress), missing-day `day-changed` without `item`, bounded outbox & acknowledgement regressions (`50d3284`).
  - `src/components/app-shell/useAutoSync.test.ts`: Dropbox/Drive periodic full sync under continuous live events & `queued` coalescing, OneDrive idle-polling exclusion preserved, `noteFullCheck` & hidden-workspace freshness preserved.
  - `src/test/dailySyncServer.test.ts` & `src/test/oneDriveDailyEvents.test.ts`: Google Drive `trashed: true` (HTTP 200) treated as absence (not `403`), Dropbox `not_found`, OneDrive verified-path lookup, hashed missing-day notices, cached publisher omitting `dayId` fallback, `Retry-After` forwarding.
- **Deployment order (mandatory per `README.md:224`):** deploy `workers/onedrive-events` **before** Pages and **MCP Worker** in `dev`, verify live updates (including MCP agent writes to mixed-case OneDrive folders), and repeat Worker-before-Pages+MCP when promoting to `main`.

---

### PR 4a — Agent Access explicit workspace consent & onboarding guard *(UI / client)*

**Reference commits (`diegobit/rivolo-app`):** `340c177` (UI + client `accountId` payload hunks).

#### Problems verified in AIT (`c576beb`)
1. **Ready workspaces auto-checked in Settings** (`src/components/settings/WorkspaceAgentAccessSection.tsx:88,109`): `overrides[role] ?? true` pre-selects Personal and Team by default.
2. **Stale Retry button can grant access to an unchecked workspace** (`src/components/settings/WorkspaceAgentAccessSection.tsx:118-120`).
3. **First-run onboarding can auto-enable skipped or changed workspaces** (`src/routes/OneDriveCallback.tsx:33,53`, `src/components/app-shell/useOnboardingAgentAccess.ts:77,137`): `setupRoles` captured before exchange can enable a workspace skipped by `alsoConnect` or altered before/during async staging, and legacy role-only pending/failure records lack target bindings.
4. **Client does not send workspace `accountId` on OneDrive Agent Access enable** (`src/lib/agentAccess.ts:77`, `src/lib/workspaceAgentAccess.ts:72-85`, `src/routes/Settings.tsx:588`).

#### Planned changes
- `src/components/settings/WorkspaceAgentAccessSection.tsx`:
  - Replace `overrides` default-true logic with explicit `chosenRoles: AgentAccessWorkspaceRole[]` starting empty `[]`.
  - Clear `chosenRoles` when `view.state === 'enabled'` and prune roles that stop being `ready`.
  - Require `selectedRoles` to match `setupFailure.requestedRoles` (when `selectingInitialRoles`) for `canRetry`, and gate Retry on `showSelectionControls && canRetry`.
- First-run onboarding consent boundary (`src/routes/OneDriveCallback.tsx`, `src/lib/agentAccessOnboarding.ts`, `src/components/app-shell/useOnboardingAgentAccess.ts`):
  - **Confirmed policy (one-click first-run):** Preserve AIT's one-click first-run onboarding *only* for workspaces confirmed established and unchanged by that sign-in: bind each pending onboarding role to the exact `(workspaceId, accountId, targetGeneration)` confirmed by `finishOneDriveSetup` (excluding any workspace skipped by `alsoConnect`), **revalidate those original consent bindings both before staging AND immediately before final commit inside `enableSelections` (`:77`)**, reject/discard legacy role-only pending and failure records lacking bindings, and prevent stale onboarding retries from granting access.
- Client `accountId` payload (forward-compatible before PR 4b lands):
  - Add `accountId: string` to `AgentAccessEnableTarget` (`src/lib/agentAccess.ts`), populate it from `OneDriveState` in `src/lib/workspaceAgentAccess.ts` (require `connected && folder && state.accountId`) and `src/routes/Settings.tsx:588`, and include it in `/api/onedrive/mcp-enable` requests.

#### Tests & Verification (PR 4a)
- Unit/UI tests: `WorkspaceAgentAccessSection.test.tsx` (starts unchecked, clears on enable/unready, Retry hides on selection change), `agentAccessOnboarding.test.ts` & `useOnboardingAgentAccess` tests (skipped `alsoConnect` excluded, bindings revalidated immediately before commit after async staging, legacy role-only pending/failure records rejected, stale retry blocked), `agentAccess.test.ts`, `workspaceAgentAccess.test.ts`.
- Built-app E2E (`npm run test:e2e:built`, Chromium desktop + WebKit mobile): update Agent Access Playwright specs to explicitly check workspaces; verify narrow mobile touch targets & both Rivolo and AIT identities.
- GUI deliverables: before/after desktop & mobile screenshots on `pr-assets/<branch>` + Cloudflare preview URL.
- Deploy PR 4a to `dev` (and `main`) ahead of PR 4b so active clients send `accountId`.

---

### PR 4b — Server `accountId` enforcement, duplicate-folder rejection & OneDrive MCP write guard *(Pages Functions + MCP Worker)*

**Reference commits (`diegobit/rivolo-app`):** `387361a` (authorization & ambiguous-write guards, excluding `ONEDRIVE_AGENT_ACCESS` flag) + `340c177` (server `accountId` verification).

#### Problems verified in AIT (`c576beb`)
1. **OneDrive Agent Access does not verify Microsoft `accountId` & pre-upgrade staged rows lack verification** (`functions/_lib/mcpAgentAccess.ts:173`, `functions/api/onedrive/mcp-enable.ts:98-101`, `functions/_lib/mcpConnections.ts:547,661`): A refresh cookie for a different Microsoft account that also has access to the shared folder succeeds, and pre-upgrade staged OneDrive rows in `mcp_setup_targets` have no evidence that the browser verified `accountId`.
2. **Two Microsoft accounts can stage the same shared OneDrive folder as Personal and Team (and folder IDs are case-sensitive)** (`functions/_lib/mcpConnections.ts:723,731`, `functions/_lib/providerProfiles.ts:297`): `canonicalId` includes `providerAccountId`, and `providerProfileTargetKey` returns raw-case folder addresses.
3. **OneDrive hosted MCP writes pass an empty commit guard & lack confirmed-refusal vs. ambiguous-commit classification** (`mcp/remoteServer.ts:436`, `mcp/hostedDailyNotes.ts:115`, `mcp/remoteServer.ts:479`).

#### Planned changes
- **Fail-closed OneDrive `accountId` verification (`functions/_lib/mcpAgentAccess.ts`, `functions/api/onedrive/mcp-enable.ts`):**
  - Require `accountId` in `parseOneDriveEnableBody`: fail closed when missing with an actionable `400 INVALID_REQUEST` prompting cached PWA clients to reload/update Rivolo (never silently accept an unverifiable account).
  - Fetch `account = await fetchOneDriveAccount(token.access_token)` first; return `409 AUTH_RECONNECT` if `account.accountId !== input.accountId`.
- **Pre-upgrade staged OneDrive transactions & case-insensitive duplicate detection (`functions/_lib/mcpConnections.ts`):**
  - Record verification metadata on newly staged OneDrive targets (e.g., inside the existing staged payload/marker without breaking D1 migrations) and **reject/expire any outstanding unverified pre-upgrade OneDrive stage at `McpSetupTransactionRepository.commit` (`:661`)** so the client must restage through the new `mcp-enable`. Preserve idempotent recovery for transactions already committed (`committed_connection_id` already set).
  - **Do NOT change `providerProfileTargetKey` (`functions/_lib/providerProfiles.ts:297`) to lowercase:** AIT's D1 migration (`migrations/0008_mcp_workspace_connections.sql:45`) derives `target_key` from raw `daily_folder_id`, and membership lookup (`mcpConnections.ts:919`) and final target check (`mcpConnections.ts:986`) require exact matches. Instead, introduce a **separate normalized duplicate-comparison key** (lowercased OneDrive folder address, account-independent) solely for `DUPLICATE_TARGET` checks (`mcpConnections.ts:731`), while keeping raw `providerProfileTargetKey` and `providerAccountId` in D1 storage, profile ownership, and convergence comparisons (`keptCanonicalIds` / `profileCanonicalId`).
- **OneDrive hosted MCP final authorization commit guard & ambiguous-write classification (`mcp/remoteServer.ts:436,479`, `mcp/hostedDailyNotes.ts:115`):**
  - Wire a real `beforeCommit` final authorization guard into `createHostedOneDriveNotes` (checking active token, profile, connection, workspace membership, and write scope immediately before committing to Graph — matching `387361a`'s OneDrive scope).
  - Place confirmed-refusal vs. potentially-committed cloud write classification (`ProviderWriteNotAppliedError` when `sent` failed with Graph `< 500 && !== 408` or pre-commit failure other than `UndeferredUpload.created`, plus retryable `GraphConflict` and vanished-day `onVanished` / `404`→`GraphConflict`) in `mcp/hostedDailyNotes.ts` feeding the durable writer in `mcp/remoteServer.ts:479`.
  - *Explicit scope boundary:* Google Drive `writeHosted` (`src/lib/googleDriveDailyRemote.ts:331`, including repair uploads) and legacy Dropbox/Google Drive adapters (`mcp/remoteServer.ts:457`) bypass `beforeCommit` today and are out of scope for this backport (tracked separately unless Diego wants them expanded here).

#### Tests & Verification (PR 4b)
- D1 & Function tests (using current D1 migrations per `tests/AGENTS.md`):
  - Direct & staged OneDrive enablement (including a **successful single-workspace mixed-case folder setup regression** verifying D1 `target_key` lookup/final-target exact matching still passes), missing `accountId` actionable reload error (cached old-client simulation), mismatched `accountId` (`409 AUTH_RECONNECT`), pre-upgrade unverified staged OneDrive rows rejected at `commit`, already-committed transaction idempotency preserved.
  - Two Microsoft accounts targeting the same shared OneDrive folder with different casing rejected with `409 DUPLICATE_TARGET`, while profile ownership/convergence still distinguishes accounts.
- Hosted MCP tests (`npm test` + `npm run test:mcp-runtime`):
  - Revoked token, profile, connection, membership, or write scope rejected by `beforeCommit` before Graph write lands.
  - Operation reservation & replay in `mcp/remoteServer.ts` tested separately from D1 setup recovery:
    - pre-commit failures (other than `UndeferredUpload.created`) and post-send Graph `< 500 && !== 408` errors cleanly throw `ProviderWriteNotAppliedError` (not marked ambiguous);
    - post-send HTTP `408`, `5xx`, network errors, and early-committed `UndeferredUpload` remain ambiguous for idempotent recovery;
    - retryable `GraphConflict` (409/412) and vanished-day handling (`onVanished` / `404`→`GraphConflict`) are explicitly tested as distinct branches.
- Deployment note: deploy **Pages + MCP Worker** on `dev` (after PR 4a), then promote to `main` after `dev` verification.

---

## 5. Rollout Order & Decisions for Diego

Recommended sequence (all PRs target `dev` first, then promote `dev` → `main` after `dev` verification):

1. **PR 0** — `scripts/serve-e2e.mjs` HTTP/1 socket close *(test-only)*.
2. **PR 1** — Editor save queue, append-path safety, 3-way merge, cursor preservation & scroll restore *(Pages + MCP Worker)*.
3. **PR 2** — `keepDevice` lifecycle, attribution, PR `#110` tests, & OneDrive durability/migration/isolation hardening *(Pages + MCP Worker)*.
4. **PR 3** — Per-day relay protocol, shared OneDrive room identity with MCP, Google Drive trash/Dropbox `not_found`, browser dedupe removal, backoff/scheduling & Worker invalidation *(deploy `workers/onedrive-events` **before** Pages + MCP Worker in `dev` and `main`)*.
5. **PR 4a** — Agent Access explicit workspace opt-in UI, stale Retry fix, onboarding consent bindings + client `accountId` *(Pages; deploy ahead of PR 4b)*.
6. **PR 4b** — Server `accountId` fail-closed enforcement, pre-upgrade stage rejection, case-insensitive cross-account duplicate folder check, OneDrive MCP write commit guard & ambiguous-write classification *(Pages + MCP Worker)*.

### Confirmed product decisions
1. **First-run AIT onboarding consent (PR 4a):** **Confirmed — one-click for established, unchanged workspaces.** Preserve AIT's one-click first-run onboarding strictly for workspaces confirmed bound and unchanged by that sign-in (with pre-commit revalidation, skipped-`alsoConnect` exclusion, and rejection of legacy role-only records).
2. **OneDrive overdue-event full-check promotion (PR 3):** **Confirmed.** Keep OneDrive free of idle interval polling (per `README.md:192`), and promote an overdue `remote-event`/`queued` pass to a full check once `AUTO_SYNC_INTERVAL_MS` has elapsed.
3. **Dropbox & Google Drive hosted MCP commit guards (PR 4b scope):** **Confirmed — OneDrive-only in PR 4b.** Keep PR 4b's final write authorization guard OneDrive-only (matching `diegobit` `387361a`) and track Dropbox/Google Drive hosted commit guards separately.

---

## 6. Delivery Status

All six PRs merged into `dev` and promoted to production:

- `dev`: PRs #95–#100 merged (`116c41a`).
- `main`: [PR #101](https://github.com/aitechnologies-it/rivolo-app/pull/101) merged (`3b0d3c6`); post-merge CI run `50335975674` passed.
- Deployed in rollout order (Worker before Pages + MCP Worker):
  - `dev`: `rivolo-onedrive-events-dev` (`92b0ef3f-4717-401c-9159-2994f9826692`), `rivolo-mcp-dev` (`44e66c80-706a-4975-8bbd-9800828d69a1`), Pages `e7a414de-a936-4037-9637-b354e10f24d7`.
  - production: `rivolo-onedrive-events` (`e43e2a74-c6bd-48d4-a43d-31c1e0b4665b`), `rivolo-mcp` (`c4aa173a-df5f-42c4-a6bd-e82fc6e84d88`), Pages `42fdb49e-1ffe-4e15-8733-24113c2e8906` for `3b0d3c6`.
  - D1: 0 pending migrations on `rivolo-mcp-dev` and `rivolo-mcp`.
- Verification: `npm test` (133 files / 1,297 tests), `test:mcp-runtime`, `test:events-runtime`, `lint`, `build`, `mcp:worker:build`, and `test:e2e:built` (73 passed, 2 skipped).

Manual checks not yet run: physical iOS Safari and installed PWA flows, live Microsoft personal/business, Dropbox and Google Drive accounts, and OneDrive mixed-case folder reconnection catch-up. Follow-ups tracked separately: Dropbox/Google Drive hosted MCP write-authorization guards and OAuth generation counters.
