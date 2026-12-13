# Warn when a notebook's sync provider is disconnected

Date: 13 December 2026. Branch: `t3/onedrive-disconnected-warning`, from `main` at `3776068`.

## Problem

On an iPhone the Team notebook still had OneDrive selected, but OneDrive was no longer signed in (`connected: false`). Nothing said so. The only trace was a grey "Disconnected" under Pull and Push in the mobile menu. Notes stayed on the phone and colleagues' notes stopped arriving, with no warning.

The amber attention badge has three sources (`src/lib/attention.ts`):

1. local saves failing;
2. a pull or push that just failed (`syncAttention`, kept in memory only);
3. no provider chosen (`activeProvider === null`, setup notice).

A chosen provider that lost its sign-in matches none of them. It happens when the token refresh returns 401 (`src/lib/oneDriveAuth.ts`, same in `googleDriveAuth.ts`), which sets `connected: false` without a message. Any error from that run lives in memory and is gone after a reload; auto-sync then stops, so no new error is recorded.

A deliberate Disconnect in Settings clears the active provider (`disconnectProvider` in `src/lib/sync.ts`), so "provider chosen but not connected" only means a sign-in that was lost.

## Behavior

- New attention item `sync-disconnected` when the shown notebook has a provider chosen and its status is not connected.
  - Title: "Team notebook is disconnected" (or Personal) with workspaces; "OneDrive is disconnected" (provider label) without.
  - Description: "Sign in to OneDrive again to sync. Until then, notes stay on this device."
  - Links to Settings → Sync for that provider, where Connect is offered.
  - Not dismissible. It is derived from stored state, so it survives reloads and clears itself once reconnected.
- It supersedes `sync-attention` while disconnected: any pending error is resolved by signing in again, and two amber items for one cause are noise.
- Mobile menu: the warning takes the place of Pull and Push, which cannot run while disconnected (same treatment as the refused-push case).
- Settings shows it as a banner like the other non-setup items.

## Scope

Provider-agnostic: OneDrive, Dropbox and Google Drive all report `connected` through `SyncStatus`. Display only; no change to sync, auth or shared merge logic.

Only the shown notebook is covered, like the existing sync attention. A disconnected Team while viewing Personal is not flagged; that needs per-notebook status in the shell and is left as a follow-up.

## Not in scope

Why the sign-in was lost (refresh cookie lifetime, iOS storage, token rotation races) is investigated separately.

## Tests

- `src/lib/attention.test.ts`: the item appears for a chosen but disconnected provider, names the notebook, and replaces the sync error.
- `src/components/AppShell.test.tsx`: the shell reads the stored status, so the warning shows without any sync error and clears on reconnect. Four existing fixtures picked a provider without marking it connected; they now say `connected: true`, which is what they describe.
- `src/components/app-shell/MobileMenu.test.tsx`: the warning replaces Pull and Push.
- `tests/e2e/sync-disconnected.spec.ts` (Chromium desktop and WebKit iPhone 13): a real Dropbox connection whose token refresh is refused with 401 shows the warning on the Timeline, keeps it after a reload, and links to Connect. It fails with the shell wiring removed.
- `npm test`: 1144 passed. Lint and type checks pass.

## Not done

- Physical iOS Safari and installed PWA checks. Layout was checked in WebKit at 390 and 320 px and in Chromium at 1440 px.
- A real OneDrive token expiry; the browser journey uses Dropbox, which shares the same `connected` status path.
