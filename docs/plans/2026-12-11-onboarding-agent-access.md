# Agent access during first-run setup

Date: 11 December 2026. Branch: `feat/onboarding-agent-access`, from `main` at `854c87d`.

## Goal

The AIT first-run setup signs in to Microsoft once and connects Personal and Team. After that, the user still had to open Settings and press Enable Agent access for each notebook. This change turns Agent access on as part of that setup, and shows the result until the user keeps it or turns it off.

## Decision

Settled with the owner on 11 December 2026:

- Automatic, but **only in the first-run setup**, never on a reconnect. The setup request is the only writer, and it exists only when a workspace has no sync yet.
- Personal and Team are both enabled. A notebook whose first sync is not finished yet stays pending and is enabled later, once, when its daily folder exists.
- Turning access off, from the notice or from Settings, cancels any role still pending. A later sign-in never re-enables it.
- The enablement is disclosed by a notice that stays until answered, not a toast.

## Behavior

1. `OneDriveCallback` records the roles the setup sign-in covers (`workspaceSetup.oneDriveSetupRoles`) only when `finishOneDriveSetup` reports a first-run setup (`src/routes/OneDriveCallback.tsx`).
2. `useOnboardingAgentAccess` (`src/components/app-shell/useOnboardingAgentAccess.ts`) runs from the app shell. It polls the workspace candidates every 5 s for up to 24 attempts per visit; a pending request survives reloads for 14 days.
3. Ready notebooks are enabled. Two at once go through the staged setup (`startAgentAccessSetup` → `stageAgentAccessTarget` → `commitAgentAccessSetup`), so both folders are verified before either profile exists. One notebook uses the single enable endpoint. Connected-but-not-ready roles wait; unconnected roles are dropped.
4. Failures never fail the sync. A revoked grant settles the role; anything else leaves the request for the next visit.
5. `AgentAccessOnNotice` (`src/components/app-shell/AgentAccessOnNotice.tsx`) states what is on and what it means, with **Keep on** and **Turn off**. Turn off disables access and cancels the request.
6. `Privacy.tsx` section E now names first-run setup as an activation path and the notice as a way to turn it off.

## Scope

Applies to the OneDrive first-run setup. Dropbox and Google Drive have no first-run setup, so nothing changes for them. Reconnects from Settings are untouched: they still require the explicit Enable button.

## Risks

- **Team is shared.** Enabling it makes agent writes visible to colleagues, and agent-written lines can show the Microsoft display name. The notice names both notebooks; Team is not silent.
- **Per browser.** The MCP session cookie is per browser, so the notice and the enabled state are per browser too.
- **Timing.** The callback cannot enable: the daily folder does not exist yet. The request waits for the first sync, which is why it is persisted.
- **User removal.** Removing access in Settings or from the notice cancels the request (`cancelOnboardingAgentAccess`), including a role still waiting.

## Tests

- `src/lib/agentAccessOnboarding.test.ts`: request round-trip, ready/waiting/unconnected planning, expiry, notice lifetime, cancellation.
- `src/lib/workspaceSetup.test.ts`: the roles a setup sign-in covers are read before the setup is consumed, and a Settings sign-in reports none.
- `npm test` passes except four pre-existing failures in `src/lib/llm/openaiRequest.test.ts`, which also fail on `main` at `854c87d`.

## Not done

- Turning off Agent access from the OneDrive disconnect flow is already handled by the Settings safety check; the server-side disconnect handler is unchanged.
- Physical-device PWA and iOS Safari checks: not run here. The notice was checked at 320, 390 and 1280 px in Chromium.
