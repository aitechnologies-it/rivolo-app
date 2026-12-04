# Browser reliability changes

Baseline local first failure on macOS WebKit. Dropbox's callback loaded while the lease still belonged to the outgoing document. The Dropbox upgrade test reported a disabled button and the sync panel identified the tab as secondary. The revised redirect waits for local saves and releases the current owner's lease after scheduling navigation. The existing upgrade flow checks that the current tab can sync and migrate the original archive. J5 and the coordinator tests independently protect a real second tab and ownership of the lease.

The geometry assertions previously embedded in `J3: import, export, malformed import, and reopen preserve actual notes` now run in `Scroll to Today stays reachable in the timeline and mobile search` in the same spec. The assertion first reached J3 with the historical return-to-today changes. The test owns launcher visibility, positioning, hit area and navigation after scrolling. It is called by the regular Playwright projects. J3 retains the export, malformed input and exact note checks after reopening. This removes the dependency between storage setup and the amount of scrollable search content. The new fixture needs enough matches to scroll past the app's threshold on both browsers.

Focused browser verification:

```sh
npm run test:e2e:built -- tests/e2e/local-journeys.spec.ts --grep 'J3: import|Scroll to Today'
npm run test:e2e:built -- tests/e2e/daily-sync-upgrade.spec.ts tests/e2e/concurrency-chat.spec.ts --grep 'Dropbox upgrade|J5:'
```

The original desktop workspace-switch diagnostic repeated warmed switches and sampled editor and badge geometry for several seconds. The replacement controls a single real Graph response and switches once while the response is pending. The browser test owns the cached Team note, absence of an extra Graph pass and the new text when the pending download commits. The All journey remains the browser owner for attribution controls, the keyboard/touch chooser and refresh from the relay. Latency is attached to the switch report without a time threshold. The reduced fixture drops fixed sampling windows and still exercises the daily folder hierarchy and both notebook identities.

The former OneDrive Agent journey set up a token, revoked it through a folder change, then repeated setup before testing disconnect under the same test timeout. Both paths now start with independent ready fixtures and check a real token before and after the action. The folder-change case still tests cancellation, and both verify that the stored credential is removed. The privacy and layout assertions stay with the folder-change case.

The new legacy workspace journey owns upgrade of an installed notebook with a native SQLite snapshot, including the original notes and binding after reopening and a fresh Personal view. Workspace runtime tests still own simultaneous initialization and the connected-but-empty case.

On local WebKit, both the extracted scroll test and the migration test passed on the intended build. Inverting the launcher's visibility and assigning a populated notebook to Personal made the corresponding tests fail. Both source files were restored before running the full suite.

The first AIT PR run showed the Today card briefly leave the viewport, then captured the page back at the top with the launcher absent. The scroll test now waits for the launcher while scrolling, then checks the position and tap target. A temporary WebKit probe that restored the old scroll position immediately after the first jump reproduced the old failure and passed with the new wait. MCP passed in the same CI job after Playwright reported the failure.

```sh
npm run test:e2e:built -- tests/e2e/legacy-workspace.spec.ts tests/e2e/onedrive-agent-access.spec.ts tests/e2e/workspace-switch.spec.ts
```
