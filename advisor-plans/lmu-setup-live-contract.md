# LMU setup live updates and editor contract

Plans: [UI](lmu-setup-live-ui-plan.md), [backend](lmu-setup-live-backend-plan.md).

## Agreed boundary
Reuse existing LMU HTTP API in `apps/backend/src/routes/games/lmu-setups.ts`, including guarded file paths, original-byte import, exclusive creation, stale-source rejection and existing errors. No HTTP shape changes.

After successful setup creation, server broadcasts `{ "type": "lmu-setups-updated" }` through existing websocket notification transport. No payload fields beyond required string `type`; no authentication change. Failed saves emit no success event. All mounted clients invalidate `lmu-setup-files`; websocket reconnection invalidates that listing to catch missed changes. Updates never replace an editor's pending edits. This scope covers application saves/imports, not arbitrary external filesystem edits.

Dedicated editor: `/lmu/setups/edit?path=<URL-encoded relative setup path>`. Path remains server-validated by existing setup-content API. Browser remains `/lmu/setups`; guides unchanged. Direct navigation/reload loads source from server, with visible loading/error state. Import and row opening navigate to editor; list no longer embeds editor. Comparison stays on list.

## Observable integration acceptance
- AC1: importing in one browser updates another connected setup list without refresh.
- AC2: reconnect fetches changes missed while disconnected; failed save adds no list entry.
- AC3: opening row navigates to dedicated editor; direct URL/reload loads correct file; missing/invalid path shows error.
- AC4: editing, reset, save-new/download and pending-edit confirmation retain existing safeguards; notifications never discard edits.

## Shared E2E scenarios (integration owner: parent)
- E1 (AC1): two real browser tabs on running application; import uniquely named fixture through first tab; second lists it without navigation/refresh.
- E2 (AC2): disconnect second tab websocket, import another unique file, reconnect; list includes missed file. Attempt duplicate filename; visible collision error and no duplicate row.
- E3 (AC3): click imported row, observe edit URL and values; reload; same file/values. Open missing path; visible error rather than previous setup.
- E4 (AC4): change click, receive another import notification, observe pending preview retained; reset restores source; save-new creates distinct file. Exercise existing download and pending-navigation confirmation paths.

Use real backend and isolated uniquely named fixture files; remove only verification-created files. Existing E2E suite should be extended where suitable; otherwise browser-driven scenarios above are minimal runnable integration harness. Record actual results, not planned tests, at delivery.

## Executed evidence

Browser-driven checks against the running development application and real backend:
- E1 passed: UI import navigated writer to editor; second connected list displayed new file without refresh. Save-new also updated second list.
- E2 passed: closed application websocket before raw HTTP import; automatic reconnect displayed missed file. Duplicate UI import showed `Setup file already exists; choose another name`, with no extra row.
- E3 passed: row navigation, import navigation and editor reload loaded correct setup. Saved file URL changed to new path; reload retained fuel index 96 while original remained 95. Missing path, missing file, malformed SVM and traversal each showed errors without stale editor. Held an older source request, navigated back and opened original, then released older response: original remained selected with index 95, not delayed file's 96.
- E4 passed for pending-edit preservation on notification, reset, confirmed/cancelled dirty navigation, comparison and exclusive save-new. Download control generated SVM bytes containing `FuelSetting=96`; browser did not expose a completed disk download, so OS download persistence is not verified.

Supplemental gates:
- `bun check --build client/tsconfig.json`: passed (1,208 files, two projects).
- `bun check --build apps/backend/tsconfig.json`: passed (1,016 files).
- `bun test apps/backend/test/setups/lmu/lmu-setup-files.test.ts --timeout 60000`: 7 passed. File-symlink proof unavailable on Windows (`EPERM`).
- `bun test packages/tooling-release/test/changelog.test.ts --timeout 60000`: 11 passed.

Updated existing responsive Playwright expectations for dedicated route and guarded exit; full Playwright suite not executed. Removed all four verification-created setup files; retained originally requested Ginetta/Fuji import.

### Verification after integration with main

On Windows, Chromium exercised the real application and backend against an isolated setup directory:

- `playwright/tests/tunes/lmu-live.spec.ts`: passed. An import appeared in a second tab without refresh. While that tab's application socket was disconnected, duplicate save failed and save-new succeeded. Reconnect displayed the missed file exactly once. A missing editor path showed an error without stale content.
- Both `LMU setup` cases in `playwright/tests/responsive/lmu-screenshots.spec.ts`: passed. Reload opened the editor, comparison and import dialogs rendered, and guarded navigation preserved or discarded pending edits as requested. Chromium downloaded `baseline-raceiq.svm`; the file saved to disk contained `FuelSetting=96`.
- Backend and client typechecks passed. The four focused setup, assistant knowledge, driver coach, and Paraglide cache test files passed all 35 tests.
