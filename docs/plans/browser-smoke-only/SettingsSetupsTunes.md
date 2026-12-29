# SettingsSetupsTunes checklist

One line per browser test. Tick a line only when the old test is gone or kept, and name the result:
`unit`, `integration`, `covered`, `dropped` or `journey`, then the path and test name.

## `apps/e2e/tests/tunes/ac-evo.spec.ts`

- [x] 16: create setup, preserve values through edit, duplicate, delete → journey `apps/e2e/tests/tunes/ac-evo.spec.ts` "creates, edits and deletes a setup"; duplicate → integration `packages/setups/test/integration/tune-crud.test.ts` "ac-evo: a setup keeps its values …" (break: duplicate stores `{}` instead of `existing.settings`)
- [x] 81: import page renders empty state when Documents folder absent → unit `packages/setups/test/unit/import-setup-file.test.tsx` "AC EVO: a missing setups folder names the place RaceIQ looked"; break: missing-folder branch → `false`

## `apps/e2e/tests/tunes/acc.spec.ts`

- [x] 16: create setup with tyre values, duplicate, delete → unit `packages/setups/test/unit/setup-forms.test.tsx` "ACC tyre clicks land on their own corner of the setup file"; break: `FillForm.tsx` `slice(0, len)` → `slice(0, 1)`; + integration `packages/setups/test/integration/tune-crud.test.ts` "acc: a setup keeps its values …" (break: duplicate stores `{}` instead of `existing.settings`)
- [x] 60: import page renders empty state when Documents folder absent → unit `packages/setups/test/unit/import-setup-file.test.tsx` "ACC: a missing setups folder names the place RaceIQ looked"; break: missing-folder branch → `false`

## `apps/e2e/tests/tunes/experiments.spec.ts`

- [x] 5: shows setup-seeded v1 immediately after session creation → journey `apps/e2e/tests/tunes/experiments.spec.ts` "an experiment started from a setup opens with that setup as its head version"
- [x] 54: API creation seeds v1 from selected ACC and AC Evo setups → integration `apps/backend/test/integration/experiments/experiment-lifecycle.test.ts` "acc / ac-evo: an experiment created from a setup opens with that setup as v1"; break: drop `setSessionHead(id, baseTestId)`
- [x] 89: streams Race engineer reply before completion without reload → unit `packages/setups/test/unit/tune-setup-chat.test.tsx` "a race engineer reply shows while it is still coming in, then the finished turn is read again"; break: drop `invalidateQueries` of `experiment-tests`

## `apps/e2e/tests/tunes/fm23.spec.ts`

- [x] 31: create, duplicate, and delete a tune via the API + list UI → integration `packages/setups/test/integration/tune-crud.test.ts` "fm-2023: a setup keeps its values through create, edit and duplicate, and only the deleted copy goes"; break: duplicate stores `{}` instead of `existing.settings`; + unit `packages/setups/test/unit/fm23-tune-browser.test.tsx` "duplicating your setup adds the copy to the list"; break: `duplicate.mutate` → `undefined`
- [x] 84: browser filters, pagination, clone, and refresh preserve persisted tune state → unit `packages/setups/test/unit/setup-browser.test.tsx` "shows ten setups a page, and every filter starts again at the first page" (break: drop `resetView()`), `packages/setups/test/unit/fm23-tune-browser.test.tsx` "a cloned community setup joins your list, and refresh asks for the newest catalogue" (break: `clone.mutate` → no-op); + integration `packages/setups/test/integration/tune-crud.test.ts` "a community setup is cloned …" (break: `source: "catalog-clone"` → `"user"`)
- [x] 159: browser edit, JSON import, and required-name validation persist state → unit `packages/setups/test/unit/setup-forms.test.tsx` "a Forza setup needs a name before it can be saved" (break: `disabled={!name || isSubmitting}`), "renaming a Forza setup keeps every value it had" (break: `withDefaults(undefined)`); `packages/setups/test/unit/fm23-tune-browser.test.tsx` "a JSON file becomes a setup of yours, with the units it names" (break: `lb/in` → `kgf/mm`)

## `packages/settings/test/e2e/accessible-sections.spec.ts`

- [x] 5: settings sections expose accessible controls and state changes → unit `packages/settings/test/unit/settings-sections.test.tsx` 7 tests, one per section (General, Connection, Wheel, Sound, Units, Diagnostics, About); breaks: drop `settings-language` id; `savePort < 1024` → 10; `val >= 180` → 1; drop `setSoundUrl`; drop `temperatureUnit` from save; `!res.ok` → false; drop `setLoadError(true)`

## `packages/settings/test/e2e/ai.spec.ts`

- [x] 5: OpenAI-compatible can be selected for every AI feature without a stored key → unit `packages/settings/test/unit/ai-section.test.tsx` "OpenAI-compatible can be selected for every AI feature without a stored key"; break: `AiPickers.tsx` drop `provider.id !== "openai-compatible" &&`
- [x] 32: AI settings warn about a missing OpenRouter key and report a failed key save → unit `packages/settings/test/unit/ai-section.test.tsx` "a missing OpenRouter key is named, and a failed key save is reported with the typed key kept"; break: drop `setKeyError`
- [x] 52: AI settings classify empty models and recover from controlled API error → unit `packages/settings/test/unit/ai-section.test.tsx` "a saved key is stored, no models is a normal state, and a failed refresh is announced and can be retried"; break: `refreshModels.isError` → false
- [x] 128: OpenAI analysis and chat reasoning levels persist independently → unit `packages/settings/test/unit/ai-section.test.tsx` "analysis and chat reasoning levels offer every level and are saved apart" (break: analysis save writes `chatReasoningLevel`), "a failed reasoning save is named, and reopening shows the saved levels" (break: drop `setChatSaveError`), "the reasoning level belongs to OpenAI only" (break: `provider !== ""`); storage covered by `packages/settings/test/integration/settings-routes.test.ts` "migrates legacy OpenAI reasoning and persists explicit levels independently"

## `packages/settings/test/e2e/game-installs.spec.ts`

- [x] 9: Game settings detect installs, validate and persist a folder, and keep paths local → unit `packages/settings/test/unit/games-section.test.tsx` 4 tests (breaks: `[...hiddenGames, gameId]` → `hiddenGames`; `status === 400` → 499; `status === 403` → 499); + integration `packages/lap-replay/test/integration/game-install-routes.test.ts`, `apps/backend/test/integration/routes/game-install-access.test.ts` (breaks: accept a folder without `hasGameAssets`; drop `game-installs` from the local-only route guard); + `packages/lap-replay/test/integration/f1-scene-routes.test.ts` "a game folder chosen in Settings is the one the 3D scene reads" (break: `f1DirectoryOverride` ignores `manualGameDirectory`)

## `packages/settings/test/e2e/persistence.spec.ts`

- [x] 5: settings persist through reload and can be restored → integration `packages/settings/test/integration/settings-persistence.test.ts` "units and display rates reach the settings file and are read back by a new server"; break: drop `saveSettings(merged)`; also covered by smoke `journey.spec.ts` "settings survive a restart"

## `packages/settings/test/e2e/storage.spec.ts`

- [x] 8: storage renders true-empty and recovers from controlled API error → unit `packages/settings/test/unit/storage-section.test.tsx` "no recordings and a failed load are told apart, and the totals return …"; break: `data.total === 0` → `< 0`
- [x] 60: compression conflict is announced and can be retried → unit `packages/settings/test/unit/storage-section.test.tsx` "a compression conflict is announced and can be retried"; break: `body.error` → status
- [x] 108: storage and cache totals refresh while settings stay open → unit `packages/settings/test/unit/storage-section.test.tsx` "cache and storage totals refresh while settings stay open"; break: drop `refetchInterval`

## `packages/settings/test/e2e/update-capability.spec.ts`

- [x] 5: external update capability exposes release link in Settings and modal without applying installer → unit `packages/settings/test/unit/updates-section.test.tsx` and `apps/client/test/unit/update-modal.test.tsx` (break in each: `updatesDisabled` → false), `packages/backend-core/test/unit/runtime/update-capability.test.ts` "only a Windows server installs updates itself; others name the release page" (break: `!IS_WINDOWS` → `IS_WINDOWS`)

## `packages/setups/test/e2e/ac-evo-start-and-run.spec.ts`

- [x] 77: E1, E2, E5, E9: no setup, then a saved file becomes v1, a run survives leaving, and an overwritten file is restored → unit `packages/setups/test/unit/setup-checklist.test.tsx` "a saved setup becomes the base, and one from another track is copied first", "an overwritten setup can be restored, and the new values still saved as a version" (break: `[...modified, ...kept]` → `modified`), "a failed restore says so and stays offered" (break: `failed={false}`); `packages/setups/test/unit/run-panel.test.tsx` "a run starts from the keyboard, survives leaving the page, and makes room for another" (break: drop `focus()`); `packages/setups/test/unit/start-setup-files.test.ts` (breaks: `shared`, sort order, `if (rejected)`); server covered by `apps/backend/test/integration/setups/experiment-setup-files.test.ts` "offers only stable files, keeps the base copy and restores it under a new name"; open run in the list of experiments: unit `packages/setups/test/unit/experiment-list.test.tsx` "the list of experiments shows how far the open run is, until the run ends" (breaks: drop `runProgress` from `OpenRunCard.tsx`; `openRun?.experimentId === s.id` → false)
- [x] 134: E3, E4: library setups and dropped files either work or say why not → unit `packages/setups/test/unit/new-experiment-modal.test.tsx` "a library setup typed by hand has no game file, so it cannot start an experiment" (break: `hasGameSource`), "a dropped file must be readable and for the chosen car, and a new car forgets it" (breaks: other-car check, `keptChoice`), "a dropped file is copied into the game and becomes the base of the experiment" (break: `placed.absolutePath` → null)
- [x] 169: E13: the start flow works at 360 px with visible reasons and no sideways scrolling → dropped (D2: 360 px layout); extra unit `packages/setups/test/unit/run-panel.test.tsx` "a run without a base says its laps stay unassigned"; break: `!run.version` branch
- [x] 180: E12: a ${game.id} experiment runs and only one run is open at a time → unit `packages/setups/test/unit/run-panel.test.tsx` "an open ${gameId} run is named in another experiment, which leads to it"; break: `otherRun: null`; server covered by `apps/backend/test/integration/experiments/runs/run-service.test.ts` "concurrent starts open one run"
- [x] 200: E14: the overlay widget confirms the setup, asks before ending and reports a failed action → covered `packages/overlays/test/unit/experiment-panel.test.tsx` "confirms the setup, keeps going, then ends the run", "a failed resume keeps the paused run and says why" (owned by Overlays)

## `packages/setups/test/e2e/catalogue.spec.ts`

- [x] 65: F1 2025 setup catalogue supports filters and pagination without unsupported CRUD controls → unit `apps/client/test/unit/setup-catalogues.test.tsx` "F1 2025: the catalogue lists provider setups by author, car and track, and offers no way to change them" (break: drop `readOnly`), `packages/setups/test/unit/setup-browser.test.tsx` "shows ten setups a page, and every filter starts again at the first page" (break: drop `resetView()`)
- [x] 88: ACC setup catalogue supports filters and pagination and classifies provider rows read-only → unit `apps/client/test/unit/setup-catalogues.test.tsx` "ACC: the catalogue lists provider setups by author, car and track, and offers no way to change them" (break: `readOnly={false}`), `packages/setups/test/unit/import-setup-file.test.tsx` "ACC: a missing setups folder names the place RaceIQ looked" (break: missing-folder branch → `false`)

## `packages/setups/test/e2e/deletion.spec.ts`

- [x] 47: fm-2023: linked deletion lists sessions and laps, cancels safely, then unlinks without deleting recordings → unit `packages/setups/test/unit/setup-browser.test.tsx` "a setup in use lists its sessions and lap numbers, and cancelling keeps it"; break: `.join(", ")` → `.at(0)`; server covered by `packages/setups/test/integration/tune-deletion-guard.test.ts`; confirmed deletion on the real Forza and ACC / AC EVO pages: unit `packages/setups/test/unit/setup-deletion-pages.test.tsx` "Forza / ACC: confirming the deletion of a setup in use tells the server so, and the setup leaves the list" (break in each page: drop `confirmInUse: true`)
- [x] 111: ac-evo: unlinked setup still requires confirmation → unit `packages/setups/test/unit/setup-browser.test.tsx` "an unused setup still asks first"; break: `usage && <p` → `false && <p`
- [x] 128: setup deletion cannot proceed while usage is unknown or failed, and a failed deletion can be retried → unit `packages/setups/test/unit/setup-browser.test.tsx` "nothing is deleted while its use is unknown, and a failed deletion can be retried"; breaks: drop `!usage || usageLoading || !!usageError ||`; drop `setDeleteError`

## `packages/setups/test/e2e/disposable-lifecycle.spec.ts`

- [x] 19: ${game.name} experiment lifecycle persists and recovers disposable state → integration `apps/backend/test/integration/experiments/experiment-lifecycle.test.ts` "acc / ac-evo / f1-2025: versions, focus, imported laps and undo work together until the experiment is archived"; break: undo of `import-laps` keeps `experimentId`

## `packages/setups/test/e2e/f1-lifecycle.spec.ts`

- [x] 7: F1 experiment creates, switches focus, imports laps, uses history, and archives → journey `packages/setups/test/e2e/f1-lifecycle.spec.ts`, unchanged: already one happy path, and the only one through the focus, import and undo controls

## `packages/setups/test/e2e/lmu-setups.spec.ts`

- [x] 52: E1, E2: imports and saves reach other tabs, also after a lost connection, and a taken name adds nothing → unit `apps/client/test/unit/websocket-lmu-setups.test.tsx` "the LMU setup list is read again when another tab saves a setup, and after a lost connection" (breaks: `lmu-setups-updated` branch → false; drop the `onopen` refresh); `packages/setups/test/unit/lmu-setup-workspace.test.tsx` "importing under a taken name keeps the choice, and another name opens the imported copy" (break: hide `error`)
- [x] 102: E3: a row and a direct link open the file, and a bad path shows an error without an old setup → unit `packages/setups/test/unit/lmu-setup-workspace.test.tsx` "opening a listed setup leads to its own address" (break: `search: {}`), `packages/setups/test/unit/lmu-setup-edit-page.test.tsx` "a missing file and a missing address show why, without an editor" (break: `if (error) return` → false), "a slow answer for the setup you left does not replace the one you opened" (break: query key without path)
- [x] 137: E4: pending edits survive updates, reset, download and save as a new file, and leaving asks first → unit `packages/setups/test/unit/lmu-setup-edit-page.test.tsx` "edits outlive a refreshed list of setups, and reset returns the values of the file" (break: reset no-op), "leaving with edits asks first" (break: `shouldBlockFn: () => false`), "a refused save keeps the edits, and a saved one opens the new file without touching the old" (break: `edits: []`)
- [x] 188: E4: a source changed on disk is refused with the edits kept, and without the game folder only download is left → unit `packages/setups/test/unit/lmu-setup-edit-page.test.tsx` "a refused save keeps the edits, …" (break: `error` undefined), "without the game folder the edited setup can only be downloaded" (break: `!ready || !canSaveToGame` → `!ready`); stale source covered by `apps/backend/test/integration/setups/lmu/lmu-setup-files.test.ts` "saves an exact sibling exclusively, preserves source, validates capability locks and stale hashes"; E5 page reload covered by unit `packages/setups/test/unit/lmu-setup-edit-page.test.tsx` "reloading or closing the page asks first only while there are unsaved edits" (break: remove `enableBeforeUnload`)
- [x] 218: E5: LMU setups open around the 3D car, light up parts, and leave unavailable settings alone → unit `packages/setups/test/unit/lmu-setup-values.test.tsx` "a value refuses what LMU cannot store, and an emptied one returns on leaving the field" (breaks: drop `onBlur`; drop `click < 0 ||`), "pointing at a setting lights up its part of the car"; the visible 3D canvas dropped (D2)
- [x] 252: E3, E5: two setups compare by setting, and an explanation opens in the guide → unit `packages/setups/test/unit/lmu-setup-workspace.test.tsx` "two setups compare by setting, and an explanation opens in the guide"; breaks: `rest.length === 0` → true; guide `search` → `{}`
- [x] 274: an LMU experiment starts from a saved setup and shows it read-only → unit `packages/setups/test/unit/lmu-setup-workspace.test.tsx` "an experiment about the car needs a saved setup of that car and track" (break: `focus === "car" && !setup` → false), "the setup of a version is shown with its values, read-only" (break: `parsed?.document &&` → false); server covered by `lmu-setup-files.test.ts` in `apps/backend/test/integration/setups/lmu/`
