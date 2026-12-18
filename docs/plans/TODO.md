# Plans

| Plan | Status | Blockers |
| --- | --- | --- |
| [Backport sync, editing, OneDrive, relay, and Agent Access hardening](2026-12-18-backport-diegobit-sync-hardening.md) | merged to `dev` (#95–#100) and promoted to `main` (#101); `workers/onedrive-events` and MCP Worker deployed to `dev` and production; post-merge CI green | Manual verification still pending: physical iOS Safari/PWA checks, live Microsoft personal/business, Dropbox and Google Drive account checks, and OneDrive mixed-case folder reconnection catch-up |
| [Warn when sync is disconnected](2026-12-13-sync-disconnected-warning.md) | implemented, PR open | Physical iOS Safari and installed PWA checks |
| [Settings edits the selected notebook](2026-12-03-settings-notebook-target.md) | merged to `dev` in #77 | Physical iOS Safari and installed PWA checks; live provider sign-ins |
| [AIT Rivolo · Personal and Team workspaces](2026-11-28-personal-and-team-workspaces.md) | wip | Live rollout requires configured AIT identity, model credentials and budget, and Team folder. |
| [OneDrive daily sync](2026-10-01-onedrive-daily-sync.md) | implemented; real-account, iOS/PWA and multi-device checks listed in the plan are not recorded as run | — |
| [Daily sync for Dropbox and Google Drive](2026-11-13-daily-sync-provider-parity.md) | explicit Dropbox and Drive upgrades, daily attribution, relay and hosted Agent cutover in PR #34 | Real Dropbox and Drive account tests, including Drive revision visibility and duplicate creation. Validate Worker budgets on realistic histories before rollout. |
| [OneDrive Agent access on the hosted MCP](2026-11-19-onedrive-agent-access.md) | Phases 1–2 and credential keep-alive merged to `dev`. Phases 3–4 implemented for review. | Coordinate dev Worker deployment and verify on dedicated personal and business Microsoft notebooks and physical iOS/PWA. |
