# Settings edits the selected notebook

Status **merged to `dev` in #77**. Grounded in `origin/dev` at `adb28fb` (includes #75) on 3 December 2026.

## Outcome

Choosing Personal or Team in Settings → Workspaces opens that notebook's Cloud sync and Data controls, editable, even when the Timeline shows the other notebook or All. The Timeline dropdown stays the only place that changes the Timeline. Settings highlights the row for the notebook being edited. The Timeline dropdown shows which notebook is open.

## Scope

- Settings reads and writes the selected notebook by explicit workspace ID through `getWorkspaceProviders(id)` and `getWorkspaceStorage(id)`. Global view stores keep describing the Timeline's notebook and refresh only when the edited notebook is the shown one.
- Sync actions (`connect`, `disconnect`, `activate`, `pull`, `force pull`, `push`, daily upgrade, target change) take the workspace ID. They run through the existing shared sync queue and per-workspace auto-push maps. Operations for a notebook that is not shown run quietly and report in Settings.
- OAuth: OneDrive and Dropbox sign-ins started from Settings return to `/settings?workspace=<role>#settings-sync` without changing the Timeline. The first-run OneDrive setup started from the Timeline keeps its behaviour: it opens its workspace and returns to the Timeline. Google Drive signs in through a popup bound to its workspace.
- Team connect-first, notebook conflict checks, the Agent access disable-before-retarget safety, and the primary-tab claim stay as they are, scoped to the selected notebook.
- Data import, export and restore target the selected notebook. The Timeline reloads only when it shows that notebook.
- Single-notebook Rivolo keeps one notebook, which is always the shown one.
- Async work that finishes after the selection changes completes on its own notebook and updates only that notebook's views.

## Not in scope

No data moves between notebooks. No production changes.

## Verification

- Unit: provider actions and sync actions with an explicit, non-shown workspace.
- Browser: edit Team from Personal and from All without the Timeline changing; OAuth round trip from Settings for the non-shown notebook; Team connect-first; single notebook build.
