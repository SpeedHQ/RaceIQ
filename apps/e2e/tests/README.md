# Playwright test layout

`apps/e2e/tests/` contains route-level browser specs. Config matches these domain folders; keep specs out of this directory root.

## Domains

- `smoke/`: the main journeys of the compiled app, including the first run of a new driver.
- `setup/`: startup checks of the seeded servers.
- `tunes/`: compiled/dev tune workflows that use dedicated tune data.
- `recording/`: hardware-oriented demo capture.
- `upgrade/`: the release-to-main upgrade smoke, with its own config.
- `seeded/<domain>/`: journeys against committed seeded rows, grouped by product surface (`analyse`, `chats`, `compare`, `dash`, `driver`, `live`, and `routes`).

Specs of a feature package live in `packages/<name>/test/e2e/`. `config/journeys.ts` lists every allowed spec.

Use descriptive `*.spec.ts` names that state domain and behavior. Preserve existing test titles when reorganizing files; titles are CI/debugging interfaces. One cohesive domain may have multiple focused specs rather than one mega-suite.

## Helpers

Put reusable code in `tests/support/`, next to its owning domain when possible. Cross-domain browser error collection belongs in `tests/support/browser-errors.ts`. Seeded registries/types, lap selection, analyse-frame helpers, and responsive cases/assertions stay in their contracted support modules. Tune helpers stay in `tests/support/tunes.ts`. Do not create a second helper copy in a spec folder.

Seeded specs import support with `../../support/...`; imports from seeded domain folders to repository `shared`, `server`, or `test` use `../../../../...`. Non-seeded specs use support paths appropriate to their depth. Separate `apps/client/playwright.config.ts` and Storybook snapshot tests are outside this taxonomy.

Use `getSeededLapMeta` for seeded route/control tests that need lap identity or persisted setup metadata. Use `getSeededLapTarget` only when assertions need decoded telemetry; full lap responses can exceed 200 MB. The shared Analyse controls matrix reads F1 setup availability from lap metadata and leaves telemetry loading to the browser.

Session-review telemetry reuse requires valid recorded laps. Invalid-only recordings remain useful for replay coverage but cannot satisfy review eligibility; do not change recorded validity or skip review assertions to make those fixtures pass.

## Isolation and cleanup

Treat each spec as runnable alone under its project. Use deterministic seeded rows and test-owned disposable records. Never depend on another spec's order unless existing serial/stateful semantics require it. Restore settings, notes, imports, sessions, and deletions in `finally`; cancel destructive UI actions when testing cancellation. Keep server/data paths and generated output locations unchanged.

Do not import recording fixtures merely to set up seeded route/control tests; use shared seeded laps and sessions. Keep imports that exercise import/export or capture conversion behavior, and imports that create disposable copies for destructive lifecycle tests. Shared baseline rows must survive those tests.

## Size guidance

Target source files below 225 lines. Split by cohesive route or workflow when a file grows beyond that. A larger file is acceptable only when one orchestration owns one unavoidable lifecycle and splitting would obscure setup/cleanup. Avoid speculative abstractions, duplicated selectors, compatibility shims, and undocumented manual scripts.
