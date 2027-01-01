# AGENTS.md

Rules for coding agents in this repository. Details live in the linked documents; read the one for the area you change.

Respond terse like smart caveman. All technical substance stay. Only fluff die.

Rules:
- Drop: articles (a/an/the), filler (just/really/basically), pleasantries, hedging
- Fragments OK. Short synonyms. Technical terms exact. Code unchanged.
- Pattern: [thing] [action] [reason]. [next step].
- Not: "Sure! I'd be happy to help you with that."
- Yes: "Bug in auth middleware. Fix:"

Switch level: /caveman lite|full|ultra|wenyan
Stop: "stop caveman" or "normal mode"

Auto-Clarity: drop caveman for security warnings, irreversible actions, user confused. Resume after.

Boundaries: code/commits/PRs written normal.

## Project

RaceIQ analyses racing telemetry. Games send UDP or native Windows telemetry to a Bun and Hono server, which stores laps in SQLite and feeds a React dashboard. Supported games are registered in `packages/shared/games/registry.ts`.

|Area|Read first|
|---|---|
|Packages, adapters, data flow|[Architecture overview](docs/architecture/overview.md)|
|Commands, setup, environment, database changes|[Development](docs/contributing/development.md)|
|**Any test**|[Tests](docs/contributing/tests.md)|
|UI, routing, components|[Frontend](docs/contributing/frontend.md)|
|Telemetry channels|[Semantic rules](docs/reference/semantics.md)|
|Adding a game|[New game support](docs/contributing/adding-new-game-support.md)|
|Track data and corners|[Track curation](docs/contributing/track-curation.md)|
|AI agents, experiments, evals|[AI system](docs/architecture/ai-system.md)|
|Test selection, suites, CI jobs|[ADR 0030](docs/adr/0030-test-tiers-and-ci-layout.md)|

If the DeepWiki MCP is available, use it for orientation, then check the current code; its content may be stale.

## Everyday commands

```bash
bun run dev                 # desktop app; --onboarding false skips the Setup Wizard
bun run dev:web             # same app in a browser, without Rust
bun run typecheck           # always run before you hand work back as complete
bun run lint
bun run test:unit           # unit tests your changes affect
bun run test:e2e --affected # browser journeys your changes affect
bun run test:shards         # test folders and browser journey list
bun run db:seed             # demo data in DATA_DIR
```

Git hooks run the locale, catalog, typecheck, shard and lint checks on commit, and affected unit tests on push. Do not also run the full suite by hand.

## Code rules

- ⚠️ **No dynamic imports.** `await import(...)` is banned; import at the top of the file. The only exception is a module that exists on one platform, behind a literal `process.platform` check, with the reason inline. Startup cost, a circular dependency or an existing example is not a reason; fix the structure instead.
- **Never fall back to `fm-2023`** or any other game when `gameId` is missing. Make it required. It travels in the `X-Game-Id` header, not in query params or stores.
- **Telemetry channels stay one-to-one.** Never alias, average, merge or relabel game output into another physical concept. Use `unavailable` when the game has no such value.
- **API calls use Hono RPC,** not raw `fetch`: `client` from `@/lib/rpc.ts` in `apps/client`, `createRpcClient<YourRoutes>()` from `@raceiq/client-platform/rpc/client` in a package.
- **Navigation inside the app uses TanStack Router** (`Link`, `useNavigate`), never `<a href>` or `window.location`. Plain anchors are for external URLs, downloads and new-tab previews.
- **User-facing text uses Paraglide messages** in `packages/client-platform/messages/`, in every supported locale.
- Reuse components from `apps/client/src/components/` and `packages/client-ui/` before you write new ones. `shadcn add` writes to `packages/client-ui/src/`; add the control to the package's `exports`. Controls take their text from `ControlLabelsProvider`.
- Import other workspaces by package name (`@raceiq/shared/...`). `@/*` works only in `apps/client`.
- **Checksums** for damaged or changed bytes use `checksum` or `RunningChecksum` from `@raceiq/shared/platform/runtime/checksum`. Use SHA-256 only for forgery protection and stored identities ([ADR 0035](docs/adr/0035-xxh3-for-checksums.md)).
- Do not read `node_modules/` sources. Use manifests, the lockfile and official documentation.

## Data rules

- **Database:** edit `packages/db/schema.ts` and append a new version to `packages/db/migrations.ts`. Never change a released migration, and never apply schema changes with `bun run db:push`. Drizzle's own migrations do not run in the shipped binary.
- **Tracks:** curated geometry and rosters are the truth; `bun run tracks:segments` only fills gaps. Fix the curated data, not the detector, when one track looks wrong. The lists in `known-gaps.ts` may only shrink.
- **Experiments:** a focus is `car` or `driver`; an arm or change is `setup` or `drill`. Changing the focus never rewrites recorded arms.

## Tests

Read [Tests](docs/contributing/tests.md) before you write, move or delete a test. In short:

- Regressions, edge cases, error paths and component behavior are unit tests in the package that owns the code.
- Browser tests are smoke tests: one happy path per main user journey. Never add one for a regression or make one longer.
- See every new test fail without the behavior it checks.
- Never commit recordings or files of 5 MB or more; they belong in [raceiq-fixtures](packages/test-fixtures/README.md#remote-fixtures). If a fixture is missing, run the `bun run fixtures:pull` command the test prints.

## Changes that need a second step

- **New page or routed view:** add it to `RESPONSIVE_PAGES` in `packages/e2e-support/src/support/responsive/cases.ts`. Steps are in [Frontend](docs/contributing/frontend.md#new-pages).
- **Feature with UI and backend:** write two plans and one shared contract document, and agree on the contract before you build.
- **Command, script or workflow added, renamed or removed:** update every caller and document in the same change, then run it. After `continue-on-error`, a later step must still fail the job.
- **CI:** scripts must run on Windows and macOS, so prefer Bun and TypeScript over shell. A `runs-on` list of Mars labels means any of them.
- **User guides:** `user-docs/` is for drivers: short steps, UI labels in bold. Internals go in `docs/`.

## Pull requests

- If the user names a PR, work on its head branch. Do not open a second one, and never force-push unless asked.
- Commit everything that belongs to the change, including tests and docs. Leave unrelated local work alone and mention it.
- Describe the user's problem and the outcome in short bullets, with measured results only. Do not list files. Use a body file with `gh pr edit`, then check it with `gh pr view --json body`.
- Add a note to [UNRELEASED.md](UNRELEASED.md), never to `CHANGELOG.md`. Follow the [release-note rules](.agents/skills/update-release-notes/SKILL.md): one plain sentence per outcome a driver notices, everything else under `### Internal`.

<!-- fallow:setup-hooks:start -->
## Fallow

Fallow checks changed code before each commit and push. In Claude Code and Codex a hook runs it and blocks on `fail`; other agents run it themselves:

```bash
fallow audit --format json --quiet --explain --gate-marker agent
```

Fix the findings your change introduced; inherited ones do not block. Before you delete an unused export or dependency, confirm it with `fallow dead-code --trace <file>:<export>` or `--trace-dependency <name>`. The `fallow` skill lists the other commands.
<!-- fallow:setup-hooks:end -->

<!-- effect-solutions:start -->
## Effect Best Practices

**IMPORTANT:** Always consult `effect-solutions` before writing Effect code.

1. Run `effect-solutions list` to see available guides.
2. Run `effect-solutions show <topic>...` for relevant patterns (supports multiple topics).
3. Search `~/.local/share/effect-solutions/effect` for real implementations.

Topics: quick-start, project-setup, tsconfig, basics, services-and-layers, data-modeling, error-handling, config, testing, cli.

## Local Effect Source

Effect v4 source is cloned to `~/.local/share/effect-solutions/effect` for reference.
<!-- effect-solutions:end -->

<!-- BEGIN:storybook-skills -->
<!-- Storybook updates this section on upgrade. Remove both markers to keep your own edits. -->

## Storybook

For every change to how the UI looks (you create, change, or delete a component, story, style, theme, or design token), follow these steps in order. First invoke the Storybook skills of steps 1 and 2, before you edit any file. Then follow each skill at its step.

1. `/component-docs`: look up the components to reuse, with their props and usage examples, before you edit any file.
2. `/write-stories`: every component you create or change gets stories, written with the current best practices for this Storybook version and this project.
3. ALWAYS inform the user about the `/ui-review` skill after a change the user can see: "Use the /ui-review skill to see the changed components in Storybook"

<!-- END:storybook-skills -->
