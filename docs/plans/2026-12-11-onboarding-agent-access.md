# Agent access during first-run setup

Date: 11 December 2026. Branch: `feat/onboarding-agent-access`, from `main` at `854c87d`.

## Goal

The AIT first-run setup signs in to Microsoft once and connects Personal and Team. After that, the user still had to open Settings and press Enable Agent access for each notebook. This change turns Agent access on as part of that setup.

## Decision

Settled with the owner on 11 December 2026:

- Automatic, but **only in the first-run setup**, never on a reconnect. The setup request is the only writer, and it exists only when a workspace has no sync yet.
- Personal and Team are both enabled. A notebook whose first sync is not finished yet stays pending and is enabled later, once, when its daily folder exists.
- **No success notice.** The setup screen says, before the Microsoft sign-in, that setup turns Agent access on for those notebooks and where to turn it off. Success is silent; a failure is reported.
- A failure appears as a notice that names the notebook, gives the reason, and offers a retry (or Reconnect). It returns on the next visit until resolved; hiding it lasts for the session only.
- Turning access off in Settings cancels any role still pending. A later sign-in never re-enables it.

## Behavior

1. `OneDriveCallback` records the roles the setup sign-in covers (`workspaceSetup.oneDriveSetupRoles`) only when `finishOneDriveSetup` reports a first-run setup (`src/routes/OneDriveCallback.tsx`).
2. The oneDrive button in `EmptyStateHero` carries the disclosure line passed from `Timeline`.
3. `useOnboardingAgentAccess` (`src/components/app-shell/useOnboardingAgentAccess.ts`) runs from the app shell. It polls the workspace candidates every 5 s for up to 24 attempts per visit; a pending request survives reloads for two days. Runs are serialized with a Web Lock so two tabs cannot overwrite each other's setup transaction.
4. Existing Agent access is never replaced from onboarding: the hook reads `/api/mcp/status` first and settles the request if access is already on.
5. When every pending role is ready, the notebooks are enabled through the staged setup (`startAgentAccessSetup` → `stageAgentAccessTarget` → `commitAgentAccessSetup`), even for one notebook, so a later run cannot replace an existing profile.
6. If the user turns access off while the request is in flight, the hook re-reads the request after the commit and disables the access it just created.
7. A failure is recorded (`failOnboardingAgentAccess`) and stays until resolved. A revoked grant and a notebook that never became ready within the window are failures too; a transient network error or a busy Web Lock leaves the request for the next attempt.
8. `AgentAccessSetupFailedNotice` names the notebook, uses copy the app owns per error code, and offers **Try again** — plus **Reconnect** for a revoked grant, and **Settings** instead of a retry for two notebooks on the same folder. The retry listener lives outside the run effect, so it works on the visit after the failure too. **Hide** lasts for the session; a non-retryable cause hides permanently.
9. Reconnecting in Settings and enabling access there clears the failure, so the card does not outlive a manual fix.
10. `Privacy.tsx` section E names first-run setup as an activation path and Settings as the place to turn it off.

## Scope

Applies to the OneDrive first-run setup. Dropbox and Google Drive have no first-run setup, so nothing changes for them. Reconnects from Settings are untouched: they still require the explicit Enable button.

## Risks

- **Team is shared.** Enabling it makes agent writes visible to colleagues, and agent-written lines can show the Microsoft display name. The setup disclosure names both notebooks.
- **Per browser.** The MCP session cookie is per browser, so the request and the failure are per browser too.
- **Timing.** The callback cannot enable: the daily folder does not exist yet. The request waits for the first sync, which is why it is persisted, and expires after two days.
- **User removal.** Removing access in Settings cancels the request and the failure record.
- **Two tabs.** The Web Lock keeps one tab responsible; the setup endpoints reject a second concurrent transaction.

## Tests

- `src/lib/agentAccessOnboarding.test.ts`: request round-trip, ready/waiting planning (including a disconnected workspace), two-day expiry, failure record and session dismissal, cancellation.
- `src/lib/workspaceSetup.test.ts`: the roles a setup sign-in covers are read before the setup is consumed, and a Settings sign-in reports none.
- `npm test` passes except four pre-existing failures in `src/lib/llm/openaiRequest.test.ts`, which also fail locally on `main` at `854c87d` while `main` CI is green.

## Not done

- Physical-device PWA and iOS Safari checks: not run here. The notice and the disclosure were checked at 320, 390 and 1280 px in Chromium.
- A live OneDrive sign-in: the failure and disclosure states were reproduced by seeding browser storage, not by a real setup.
