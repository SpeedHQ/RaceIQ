# AGENTS.md

This file provides guidance to coding agents working in this repository.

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


## Project Overview

RaceIQ is a full-stack racing telemetry analysis app for Forza Motorsport 2023, F1 25, Assetto Corsa Competizione, Assetto Corsa Evo, and iRacing. UDP and native Windows telemetry sources feed a Bun server, SQLite storage, and a React dashboard. See [architecture overview](docs/architecture/overview.md).

## Codebase Discovery

When available, try the DeepWiki MCP first (`read_wiki_structure`,
`read_wiki_contents`, or `ask_question`) to learn the app's architecture and
feature flows before broad code searches. Use DeepWiki for orientation, then
verify implementation details against the current checkout because its content
may be stale or unavailable. Fall back to repository search when needed.

## Completion Verification

Always run `bun run typecheck` before handing work back to user as complete.

## Cross-layer implementation plans

When a feature plan includes both UI and backend changes, split implementation into separate UI and backend plans so the work can proceed in parallel. Both plans MUST reference the same agreed contract Markdown document defining their shared API and data behavior. Agree on that contract before implementation; make each plan's dependencies and acceptance criteria explicit against it.

## Commands

```bash
# Development (starts both server and client)
bun run dev

# Server only (Bun with --watch, port 3117)
bun run dev:server

# Client only (Vite with portless)
bun run dev:client

# Tests (bun run test executes all suites; bun test runs selected files)
bun run test                        # full suite: unit, integration, recording, Playwright E2E
bun run test:smoke                  # builds the app and runs its nine main journeys against the compiled server (under a minute after the build)
bun run test:e2e --affected         # Playwright E2E for projects affected since the default-branch merge base (incl. uncommitted); reuses earlier local passes, --force ignores them
bun test --timeout 60000 apps/backend/test/unit/games/shared/parser.test.ts   # single test file

# Database
bun run db:seed              # populate DATA_DIR with committed real-lap demo data
bun run db:seed --clean      # delete all rows/files, preserve schema, then reseed
bun run db:seed --reset      # remove only seeded rows and regenerate demo data
bun run db:seed --games fm-2023,acc,ac-evo,iracing
bun run db:seed --force      # explicitly allow seeding alongside existing user data
bun run db:seed --no-cache   # import fixtures even when a snapshot of this seed is cached
bun run db:push       # sync Drizzle schema to SQLite (dev introspection only — see note below)
bun run db:generate   # generate Drizzle migration files (not used at runtime — see note below)

# Production build (client bundle + compiled server binary → dist/)
bun run build

# Run production build
bun run start

# Build Windows installer
bun run build:installer

# Client-specific
cd client && bun run build   # production build (Vite only; typecheck with `bun run typecheck`)
cd client && bun run lint    # Oxlint

# Dump mode (develop without a running game — captures raw packets)
bun run dev:dump:fm            # dump Forza Motorsport packets
bun run dev:dump:f1            # dump F1 2025 packets
bun run dev:dump:acc           # dump ACC packets

# AI development (Mastra agent playground)
bun run mastra:studio          # Studio UI (localhost:3000) reading the running dev server's in-process Mastra API (:3117)

# Utility scripts
bun run fixtures:pull          # download remote fixtures (optional paths/globs)
bun run laps:export            # export lap data
bun run laps:import            # import lap data
bun run lighthouse             # run Lighthouse audit on local dev server
bun run race-engineer:catalog        # regenerate the Race Engineer coverage matrix (callouts registry -> docs/reference/race-engineer-coverage.html and generated JSON)
bun run race-engineer:catalog:check  # fail when the generated Race Engineer coverage files are stale (--check --repeat)
bun run bench:race-engineer    # time RaceEventDetector.detect over every engineer replay preset (--runs, --passes)
bun run tracks:racing-line-bench  # solve every bundled ACC/AC Evo/FM/F1/AMS2/LMU line and AC Evo free-roam route; fails over 2 s or outside the corridor
bun run tracks:racing-line-compare  # compare generated lines with game-supplied racing lines (crossing recall/precision, wrong side on long straights)
bun run tracks:racelines          # rewrite the raceiq-racing-line path in each track/map SVG for every track/route with edges; rerun after boundary data changes
```

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `SERVER_PORT` | `3117` | HTTP/WebSocket server port |
| `UDP_PORT` | `5301` | Game telemetry UDP listen port |
| `DATA_DIR` | `./data` | Database and settings directory |

### Shared Turbo cache

Outside GitHub Actions, `postinstall` runs `scripts/dev/turbo-cache.ts`, which writes the gitignored `.turbo/config.json` so every worktree shares one Turbo cache at `<os tmpdir>/turbo-cache` (macOS `$TMPDIR`, Linux `/tmp`, Windows `%TEMP%`). Entries are keyed by task hash, so worktrees never overwrite each other's results. CI (`GITHUB_ACTIONS` set) keeps `turbo.json`'s `.turbo/cache` for `actions/cache`. Set `TURBO_CACHE_DIR` to override. `bun run turbo:clean` deletes the shared cache immediately.

### Development Onboarding Flag

<!-- fallow:setup-hooks:start -->
## Fallow checks

Use fallow for code-quality, cleanup, and setup tasks in this repository. Fallow checks the changed code before each `git commit` and `git push`. In Claude Code and Codex, a PreToolUse hook from `fallow agent install` runs this check and blocks the command when the verdict is `fail`. Other agents run the check themselves: `fallow audit --format json --quiet --explain --gate-marker agent`. If the verdict is `fail`, fix the reported findings before you try again. A JSON runtime error such as `{ "error": true, ... }` does not block.

Audit defaults to `gate=new-only`: only findings introduced by the current changeset affect the verdict. Inherited findings on touched files are reported under `attribution` and annotated with `introduced: false`, but do not block the commit. Set `[audit] gate = "all"` in `fallow.toml` to gate every finding in changed files.

For non-skill agents, treat the task map below as the local onboarding source: run the listed fallow command before destructive edits, before commits, and before pull request handoff.

## Fallow task map

| When the agent is about to... | Run |
|---|---|
| delete an "unused" export or file | `fallow dead-code --trace <file>:<export>` |
| prove a TypeScript symbol's exact consumers before refactoring | `fallow dead-code --type-aware --symbol-impact <file>:<export-or-class.method>` |
| find how one module reaches another | `fallow trace --path <from> <to>` (Reports `reachable: false` instead of failing when no import path exists; type-only hops are reported, not skipped.) |
| delete an "unused" dependency | `fallow dead-code --trace-dependency <name>` |
| migrate a dependency | `fallow trace --dependency <name> --sites` (Counts each imported name, follows one hop through project wrappers, and counts each use that it cannot resolve.) |
| commit or open a PR | `fallow audit --base <ref>` |
| read a diff before approving it | `fallow review --base <ref> --brief` (orientation, never gates: deterministic and always exit 0, unlike the audit row) |
| prioritize refactoring | `fallow health --hotspots --targets` |
| ask who owns code | `fallow health --ownership` |
| check untested-but-reachable code | `fallow health --coverage-gaps` |
| improve or check the tests of a change | `fallow mutation --plan --base <ref>` (The plan runs no code. Without `--plan`, the command runs the project tests against each mutant, so ask the user first.) |
| consolidate duplication | `fallow dupes --trace dup:<fingerprint>` |
| find feature flags | `fallow flags` |
| check which architecture rules apply to a file before changing it | `fallow guard <files>` |
| check import cycles, boundaries and policy rules after changing code | `fallow architecture` |
| surface security candidates | `fallow security` |
| understand a finding | `fallow explain <issue-type>` |
| scope a monorepo | `--workspace <glob> / --changed-workspaces <ref>` (global flags, prefix any command) |
<!-- fallow:setup-hooks:end -->


Pass `--onboarding false` to the full development command to skip the Setup
Wizard and open any RaceIQ page directly:

```bash
bun run dev --onboarding false
```

Use `--onboarding true` to force the Setup Wizard, or omit the flag to use the
persisted onboarding state normally. The server-side override is development
only and does not change `settings.json`; production builds ignore the flag.

## Architecture

### Turborepo workspaces: `apps/backend/`, `apps/client/`, `packages/`

**Server (Bun + Hono)**
- `apps/backend/src/index.ts` — Thin executable entry; `apps/backend/src/runtime/boot.ts` owns ordered startup
- `apps/backend/src/runtime/udp-listener.ts` — UDP socket listening for game telemetry packets
- `packages/backend-core/games/` — Game-owned parsers/adapters plus generic packet dispatch — see [Adding a New Game](#adding-a-new-game)
- `apps/backend/src/routes/index.ts` — Hono app composition; bounded route groups live in `apps/backend/src/routes/` and feature packages' `server/`
- `packages/backend-core/runtime/websocket-manager.ts` — WebSocket manager, 30Hz throttled broadcast to all connected clients
- `packages/backend-core/telemetry/live-pipeline.ts` — Telemetry processing pipeline (normalize → suspension fill → lap detect → sector track → pit track → track calibration → broadcast)
- `packages/game-sdk/src/lap-detection/detector.ts` — Detects lap boundaries from telemetry stream (per-game factory via adapter)
- `packages/backend-core/live-strategy/` — Live sector timing and pit/fuel/tire estimates
- `packages/backend-core/lap-analysis/corners.ts` — Game-aware racing-corner identification
- `packages/backend-core/ai/` — AI analysis system (see [AI Analysis System](#ai-analysis-system))
- `packages/db/schema.ts` — Drizzle ORM schema (profiles, sessions, laps, corners, lapAnalyses, compareAnalyses, trackOutlines)
- `packages/db/*-queries.ts` — Self-contained database query modules; `packages/backend-core/db/*-queries.ts` holds queries that also drive session capture or lap analysis
- `packages/db/migrations.ts` — Hand-rolled migration list (SQL array, version-tracked)
- `packages/db/index.ts` — Runs migrations on startup via custom runner
- `packages/backend-core/runtime/platform/tray.ts` — System tray integration (Windows)
- `packages/backend-core/runtime/update/check.ts` — Auto-update checker

### Database migration approach

Drizzle is used **only as a query builder and type-safe schema reference** — NOT for runtime migrations. Schema changes are managed via a hand-rolled migration system in `packages/db/migrations.ts`. The app compiles to a self-contained Windows binary (`raceiq.exe`); Drizzle's `migrate()` reads SQL files from disk at runtime, which would break single-binary distribution. The custom system embeds all migration SQL directly in the compiled binary.

**To add a schema change:**
1. Edit `packages/db/schema.ts` (keeps Drizzle types in sync)
2. Add a new entry at the bottom of `packages/db/migrations.ts` with the next version number and the raw SQL
3. Do NOT use `bun run db:push` to apply schema changes — it is for dev introspection only and must never drop `schema_migrations` (protected via `tablesFilter` in `drizzle.config.ts`)
4. NEVER edit historical migrations already released. Append a new migration with the next version; editing old migrations breaks production databases.

### Pipeline dependency injection

The pipeline uses `DbAdapter` and `WsAdapter` interfaces for testability:
- Production: `RealDbAdapter` (SQLite), plus a module-level `WsAdapter` delegating to `wsManager`
- Tests: `NullDbAdapter`/`NullWsAdapter` (no-op) or `CapturingDbAdapter`/`CapturingWsAdapter` (record calls)

### AI Analysis System

The AI system uses Mastra agents backed by configured Gemini, OpenAI, or local-compatible providers with streaming and prompt caching.

**Agents** (`apps/backend/src/ai/agents.ts`):
- Lap Analyst — single-lap breakdown with corner-by-corner analysis
- Compare Engineer — head-to-head lap comparison (inputs-focused)
- Chat Agent — interactive Q&A about laps and comparisons
- Race Engineer (`packages/assistant/src/mastra/agents/setup-engineer.ts`, id `setup-engineer`) — owns the CAR in an experiment; the only agent with `apply_changes`
- Driver Coach (`packages/assistant/src/mastra/agents/driver-coach.ts`, id `driver-coach`) — owns the DRIVER in an experiment; the only agent with `record_drill`

The experiment chat picks between the last two by `experiments.focus` via
`sessionAgentForFocus()` — a switch over a column the driver set, not a
coordinator agent inferring a route. Both share one session thread
(`tune-session-<id>`) so switching focus mid-conversation keeps its history,
and neither can do the other's job because the tool is simply not on it.
There is deliberately no agent-to-agent consult: handover is the driver
flipping focus. See [Experiment focus](#experiment-focus).

**Prompt files** (`packages/backend-core/ai/`): `analyst-prompt.ts`, `chat-prompt.ts`, `compare-engineer.ts`, `compare-chat-prompt.ts`, `inputs-compare-prompt.ts`, `corner-data.ts`, `format-tune.ts`

**Mastra directories** (`packages/assistant/src/mastra/` agent definitions and evals; `apps/backend/src/mastra/` tool wiring + the `mastra` instance) (LibSQL default store + DuckDB observability). In dev it is mounted **in-process** onto the RaceIQ Hono app under `/studio-api` (see `apps/backend/src/runtime/dev-studio.ts`), so the server is the sole DuckDB writer and `bun run mastra:studio` reads its real traces over HTTP — no second `mastra dev` process, no DuckDB file lock. Excluded from the prod binary via `NODE_ENV` gating.

### Experiment focus

An experiment has a **focus** — what it is currently varying — and the driver
switches it mid-session from the workspace header (fix the balance, then work
on braking, same experiment).

| Level | Column / field | Values | Mutable? |
|-------|----------------|--------|----------|
| Experiment mode | `experiments.focus` | `car` \| `driver` | **Yes** — switchable any time |
| Arm | `experiment_versions.kind` | `setup` \| `drill` | No — fixed at creation |
| One change inside an arm | `TestChange.kind` (`packages/shared/racing/experiments/types.ts`) | `setup` \| `drill` | No |

⚠️ **The three levels deliberately do NOT share a vocabulary.** Keep mode as
`car`/`driver`; source of truth is `packages/shared/racing/experiments/focus.ts`
(`versionKindForFocus`, `focusForVersionKind`, `headlineMetricForVersionKind`).

**Focus decides the NEXT arm; it never rewrites arms already recorded.**
Switching to `driver` does not turn prior versions into drills. Each arm is
judged on its own metric: setup arm → best lap, drill → lap-time spread.

**Focus ledger** — every switch is appended to `experiment_focus_events`
(append-only; a no-op re-select writes nothing) with `from_version_id`, the head
at the moment of the switch, so the version tree can mark where each era began.
Surfaced by `FocusTimeline` in the History panel and an era badge in
`VersionGraph`.

Migrations: **v39** adds the column + ledger, **v40** normalises databases that
ran v39 before the `car`/`driver` rename.

**Caching**: Analysis results cached in DB (`lapAnalyses` for single laps, `compareAnalyses` for lap pairs with a `kind` discriminator).

**Client (React 19 + Vite + TanStack Router)**
- `apps/client/src/main.tsx` — App entry point
- `apps/client/src/routes/__root.tsx` — Root layout with TanStack Router
- `apps/client/src/routeTree.gen.ts` — Auto-generated route tree (do not edit manually)
- `packages/client-platform/src/stores/telemetry.ts` — Zustand store for WebSocket connection state, current packet, packets/sec, live history arrays
- `packages/client-platform/src/stores/game.ts` — Zustand store for active game context (gameId → route mapping)
- `packages/client-platform/src/stores/ui.ts` — Zustand store for UI state (settings modal, onboarding)
- Key components:
  - `LiveTelemetry.tsx` — Real-time telemetry dashboard
  - `LapAnalyse.tsx` — Lap analysis with corner data
  - `LapComparison.tsx` — Side-by-side lap comparison
  - `TrackMap.tsx` — Track visualization
  - `TelemetryChart.tsx` — Data charting (uplot)
  - `BodyAttitude.tsx` — 3D car orientation (Three.js / React Three Fiber)
  - `AiAnalysisModal.tsx` — AI-powered analysis using configured AI provider
  - `Settings.tsx` — App settings modal (UDP port, units)
  - `TuneCatalog.tsx` — Vehicle setup tuning

**Shared (`packages/shared/`)**
- `packages/shared/telemetry/types.ts` — Telemetry packet types, enums, shared interfaces
- `packages/shared/games/` — Game adapter registry and per-game adapters — see [Adding a New Game](#adding-a-new-game)
- `packages/shared/racing/tracks/` — Track metadata, geometry, and guide logic; `packages/shared/data/tracks/` holds track data and verification signatures
- `packages/shared/data/tunes/` — Vehicle setup data (JSON)

### Data Flow

1. Game sends UDP packets → `apps/backend/src/runtime/udp-listener.ts` receives and buffers
2. `packages/backend-core/games/packet-dispatch.ts` auto-detects game via `canHandle()`, then its game-owned parser decodes binary → typed telemetry object
3. `packages/game-sdk/src/lap-detection/detector.ts` tracks lap boundaries, saves completed laps to SQLite
4. `packages/backend-core/runtime/websocket-manager.ts` broadcasts live packet to all WebSocket clients
5. Client `telemetry.ts` Zustand store receives via WebSocket → React components re-render
6. Historical data fetched via REST API (`/api/laps`, `/api/sessions`, etc.)

### Key Conventions

- Workspace imports use package names (`@raceiq/shared/...`); `@/*` → `./src/*` is the only path alias (apps/client only)
- Client proxies `/api` and `/ws` requests to `localhost:3117` via Vite dev server config
- **In-app navigation must use TanStack Router.** Use `Link` for navigational links and `useNavigate`/`router.navigate` for programmatic navigation. Never use native `<a href>` elements or `window.location.href`/`assign`/`replace` for navigation between app routes; they bypass SPA routing and can reload the entire page. Preserve route params, search params, and fragment targets through router APIs. Native anchors remain appropriate for external URLs, downloads, and intentional new-tab previews; full reloads are reserved for explicit application lifecycle operations such as completing an update.
- **API calls use Hono RPC**: in `apps/client` import `client` from `@/lib/rpc.ts` (typed against `AppType`). In a package, call `createRpcClient<YourRoutes>()` from `@raceiq/client-platform/rpc/client` with the type of that feature's own routes. Do not use raw `fetch` for API routes
- **gameId travels via `X-Game-Id` header** — not query params or effect-populated stores
- **Telemetry semantics preserve native channels one-to-one.** Never alias, average, merge, or relabel game output into a different physical concept; use `unavailable` when source lacks a semantic. Consumer projections stay explicit. Follow [telemetry semantic rules](docs/reference/semantics.md).
- Database file: `<DATA_DIR>/app.db` (SQLite)
- Settings persisted to: `<DATA_DIR>/settings.json`
- UI components use shadcn (in `packages/client-ui/src/`, imported as `@raceiq/client-ui/<control>`) with Tailwind CSS v4. `shadcn add` in `apps/client` writes there; add the new control to the package's `exports`. Controls read their own text from `ControlLabelsProvider`, never from translations
- Prioritise reusing existing components in `apps/client/src/components/`, and the shared controls in `packages/client-ui/`, before creating new components or custom markup.
- **Every new page needs UI diff setup.** When adding a page or routed view under `apps/client/src/routes/`, add it to `RESPONSIVE_PAGES` in `packages/e2e-support/src/support/responsive/cases.ts` in the same change, so PR CI captures it for the "App UI changes" comment. Pages needing seeded IDs or async data also need a path and readiness check in `apps/e2e/ui-screenshots/responsive.spec.ts`. Checks for UI missing on the base revision must go through `expectBranchFeature`, or the base capture fails. Verify with `bun run screenshots --grep <case-name>` and look at the PNG. Redirect-only and layout-only routes are exempt.
- **Translations:** all user-facing client copy must use Paraglide messages from `packages/client-platform/messages/`; add or update every supported locale before using new text.
- Client uses TanStack React Query for server state management
- 3D visualizations use React Three Fiber (Three.js wrapper for React)
- **Never fall back to "fm-2023"** when gameId is missing — make gameId required
**Release-note wording**

- Write `Features`, `Breaking`, and `Fixes` for customers. Use plain, concise wording that tells users what changed and how it affects them; avoid internal terminology and implementation details.
- Name the product surface when useful, and describe outcomes at the level users recognize.
- For breaking changes, state what users must do or what no longer works.
- For performance improvements, include measured before and after numbers, or the speedup, and say what was measured (for example "F1 25: 0.8 instead of 1.9 seconds in our tests"). Use only numbers from a repeatable benchmark against the PR's target branch; measure before writing the bullet, and never estimate.
- Keep [unreleased notes](UNRELEASED.md) to the fewest bullets that cover distinct user outcomes versus the PR's target branch. Update an existing PR bullet when related work lands; do not append a bullet per commit, game, or implementation step.
- Use one short sentence per outcome. Omit PR-only regressions, minor polish, and routine internals; keep separate bullets for distinct outcomes and breaking changes. See the [release-note workflow](.agents/skills/update-release-notes/SKILL.md).
- Keep section categories accurate. Do not claim behavior broader than shipped.
- Preserve `### Fixes` and `### Internal` headings in `UNRELEASED.md`, even when empty. Do not add an `## Unreleased` heading; the filename already identifies ongoing notes.
- ⚠️ **IMPORTANT — NO DYNAMIC IMPORTS.** `await import(...)` is **banned** in this repo. Static imports at the top of the file, always. The *only* exception is a literal platform-specific switch (e.g. a Windows-only native module guarded by `process.platform === "win32"`) where the target genuinely doesn't exist on other platforms — and even then, document the reason inline. "Lazy-load to avoid startup cost", "break a circular dep", or "match the pattern in this file" are **NOT** valid reasons — fix the architecture instead. This rule has repeatedly caused test hangs (234s `isNewer` case) and opaque module-load chains; it is non-negotiable.

### Branch and PR targeting

- If user names an existing PR, work only on that PR's head branch.
- Before committing or pushing, inspect current branch and target PR head.
- Do not create a new branch or PR when target PR exists.
- Push changes to target PR head branch; update its description in place.
- If checkout branch differs from target head, switch to target head before editing.
- Never force-push target PR branch unless user explicitly requests it.

### Pull request descriptions

- Describe the original user problem and the outcome in concise, easy-to-understand Markdown bullets. Include relevant benchmark results when available; never invent results.
- Do not list changed files or implementation-only file inventories.
- When editing PR descriptions with `gh pr edit`, preserve Markdown formatting. Do not pass `\n` inside ordinary quoted shell arguments; shell may keep it as literal text. Use a heredoc/body file or shell quoting that creates real line breaks.
- Verify the saved description with `gh pr view --json body` and confirm paragraphs and bullets contain actual line breaks before reporting completion.

### Dependency inspection

- Do not read, search, or inspect `node_modules/` source files. Treat installed dependencies as opaque; use repository code, package manifests, lockfiles, and official upstream documentation when dependency behavior matters.

### Custom Steering Wheels

The steering wheel displayed during live telemetry is file-driven. To add a custom wheel:

1. Place an image in `apps/client/public/wheels/`
2. Supported formats: `.svg`, `.webp`, `.png`, `.jpg`
3. The filename (minus extension) becomes the display name

Example: `apps/client/public/wheels/Logitech G Pro.png` → shows as "Logitech G Pro"

The wheel picker in Settings and Setup Wizard automatically discovers all images in that directory.

### Tech Stack Summary

| Layer | Technology |
|-------|-----------|
| Runtime | Bun |
| Server framework | Hono |
| Database | SQLite + Drizzle ORM |
| Frontend | React 19, Vite 8, TypeScript 6 |
| Routing | TanStack Router (file-based, auto-generated) |
| State | Zustand (client), TanStack Query (server state) |
| Styling | Tailwind CSS v4 + shadcn |
| Charts | uplot |
| 3D | Three.js + React Three Fiber |
| AI | Configured Gemini, OpenAI, or local-compatible provider |

### Game Adapter System

The app uses a registry-based adapter pattern to support multiple racing games. Each game provides a `GameAdapter` (shared) and `ServerGameAdapter` (server-only) that encapsulate all game-specific behavior.

**Shared adapter** (`packages/shared/games/types.ts` — `GameAdapter`):
- Identity: `id`, `displayName`, `shortName`, `routePrefix`
- Car/track resolution: `getCarName()`, `getTrackName()`, `getSharedTrackName()`
- Steering config: `steeringCenter`, `steeringRange` (used by corner detection)
- Coordinate system: `coordSystem` (used by track maps)
- Optional metadata: `carClassNames`, `drivetrainNames`

**Server adapter** (`packages/game-sdk/src/games/types.ts` — `ServerGameAdapter`):
- Packet detection: `canHandle(buf)` — quick check if a UDP buffer belongs to this game
- Parsing: `tryParse(buf, state)` — parse buffer into `TelemetryPacket`
- Parser state: `createParserState()` — e.g. F1's multi-packet accumulator (null if stateless)
- AI analysis: `aiSystemPrompt`, `buildAiContext(packets)`

**Registries:**
- `packages/shared/games/registry.ts` — `registerGame()`, `getGame()`, `tryGetGame()`, `getAllGames()`
- `packages/game-sdk/src/games/registry.ts` — `registerServerGame()`, `getServerGame()`, `getAllServerGames()`

**Current adapters:**
- `packages/game-fm-2023-metadata/` + `packages/game-fm-2023/` — Forza Motorsport 2023
- `packages/game-f1-2025-metadata/` + `packages/game-f1-2025/` — F1 25
- `packages/game-acc-metadata/` + `packages/game-acc/` — Assetto Corsa Competizione
- `packages/game-ac-evo-metadata/` + `packages/game-ac-evo/` — Assetto Corsa Evo
- `packages/game-iracing-metadata/` + `packages/game-iracing/` — iRacing

Follow the registry and boundary model in [architecture overview](docs/architecture/overview.md). Implement shared and server adapters, register both, then add game-specific parsing, routes, data, and focused tests. Never introduce an implicit fallback game.

### Track Segments: curated geometry is the source of truth

⚠️ **`packages/shared/racing/tracks/curation/segment-align-detect.ts` (`bun run tracks:segments`) is a FALLBACK detector, not a ground truth.** It infers corner regions from a centerline polyline so that a track with no curated geometry still gets usable segments. It will never be 100% accurate, and that is by design.

The hierarchy:

1. **Curated geometry** (`packages/shared/data/tracks/<gameId>/<slug>-segments.json` — per-game `segments` + `sectors`) — authoritative.
2. **Curated facts / roster** (`packages/shared/data/tracks/meta/<slug>.json` — corner numbers, names, `direction`, `group`) — authoritative.
3. **Detection** (`detectCornerRegions`) — best-effort. Only fills gaps; must never overwrite curated data.

**Therefore: a detector miss on a track that already ships curated geometry costs nothing.** Do not loosen detection thresholds or reshape shared rosters around one game's centerline. Fix curated data when a shipped track looks wrong; touch generator only for general bugs affecting every track.

The sanctioned-gap ledgers in `packages/test-support/src/tracks/known-gaps.ts` (`KNOWN_ALIGNMENT_GAPS`, `KNOWN_FUZZY_ALIGNMENTS`, `KNOWN_TURN_GAPS`) record accepted centerline misses. They are **shrink-only**: each entry is asserted to remain broken, so a fix forces deletion.

#### Curation coverage

Three separate claims, weakest to strongest:

| Column | Means |
|--------|-------|
| **Curated roster** | `packages/shared/data/tracks/meta/<slug>.json` has a hand-authored non-empty `corners` array. |
| **Meta human-verified** | A person checked roster against a real turn-by-turn guide and signed it off. |
| **Segments human-verified** | A person checked game's rendered geometry and signed it off. Kept separate from meta because correct roster says nothing about corner placement. |

Counts live in `docs/contributing/track-curation.md`. Refresh after curation:

```bash
bun run tracks:coverage
bun run tracks:coverage --write
```

Signatures live in `packages/shared/data/tracks/verified.json`; edits make signatures stale.
`packages/tooling-data/test/unit/tracks/track-coverage.test.ts` fails if committed table drifts from repo.

Full write-up: [track curation](docs/contributing/track-curation.md).

### Command and Script Reference Checks

When adding, removing, renaming, or changing a package command, script entry point, workflow invocation, or documented command:

1. Search repository references to old and new command/script names, including package manifests, workflows, shell wrappers, READMEs, and CI helper scripts.
2. Update every affected caller and documentation entry in the same change. Do not leave stale references or add a command without its documented execution path.
3. Run changed command or non-destructive validation path. For CI commands, execute equivalent local steps and verify failure propagation; `continue-on-error` must be followed by explicit failing gate when job must fail.
4. If command execution requires unavailable external services, run structural check proving command registration, referenced file existence, and expected exit status; report what remains unverified.

### Git Hooks (Lefthook)

Installed via `postinstall` script.

Before every commit:
- **locale message keys** — `bun run i18n:check-keys`
- **telemetry catalog** and **race engineer catalog** — regenerate and stage the generated files
- **typecheck** — `bun run typecheck`
- **test shards** — `bun run test:shards`
- **lint** — `bun run lint`

Before every push that contains code changes:
- **unit tests** — `bun run test:unit`, limited to affected packages

Do not manually run the full `bun test` suite before pushing when these hooks pass; full tests run in CI. Run focused tests when validating changed behavior.

### Pull Request Creation

When creating or updating a pull request:

1. Review `git status` and the complete diff before opening or updating the PR.
2. Commit every change relevant to the PR, including tests, documentation, configuration, and changelog updates. Do not stop after committing only the initially requested file.
3. Check for related untracked and unstaged files, and include all relevant work in the PR commit.
4. Verify the PR branch has no relevant uncommitted or untracked changes before creating or updating the PR. Leave unrelated local work untouched and call it out explicitly.
5. Do not list files in the PR description. Describe behavior, motivation, risk, and verification instead.

### Pull Request Changelog

Read and follow the [update-release-notes skill](.agents/skills/update-release-notes/SKILL.md) before writing or updating PR changelog entries.

Classify each change before editing `UNRELEASED.md`:
- **Customer-facing behavior** — add a concise user-facing bullet in `### Breaking`, `### Features`, or `### Fixes`.
- **Internal-only CI, tooling, maintenance, tests, or developer workflow** — add a concise note in `### Internal`, not under customer-facing sections.

Keep ongoing changes in `UNRELEASED.md`, not `CHANGELOG.md`. The release finalization workflow moves those notes into a versioned `CHANGELOG.md` entry and resets `UNRELEASED.md`.

Never put internal mechanics in customer-facing release notes. Run `bun test packages/tooling-release/test/unit/changelog.test.ts --timeout 60000` when changing release notes or release tooling.

### AI Evaluators

Lap Analyst and Compare Engineer outputs are gated by deterministic scorers under `packages/assistant/src/mastra/evals/scorers/`. The eval harness runs real fixture laps through an eval-only agent (pinned to `google/gemini-3-flash`), scores the output, and fails the build if any score drops below its threshold in `packages/assistant/src/mastra/evals/index.ts::SCORER_THRESHOLDS`.

**Scorers (all deterministic, no LLM judge):**
- `output-shape` — analyst output parses against `AnalystOutputSchema` (`packages/game-sdk/src/ai/schemas.ts`). Threshold 1.0.
- `corner-coverage` — fraction of the fixture's expected slowest corners mentioned. Threshold 0.7.
- `numeric-grounding` — fraction of `tuning[]` entries citing a concrete number-with-unit. Threshold 0.8.
- `unit-consistency` — metric fixtures must not leak imperial units, and vice versa. Threshold 1.0.
- `compare-directionality` — compare output correctly names the faster lap. Threshold 0.9.
- `chat-freeform-shape` — chat output is non-empty, cites real corners, no hallucinated corner names. Threshold 0.8.
- `drill-quality` — a Driver Coach drill is LOCATED (0.3), ACTIONABLE (0.3), SINGULAR (0.3), and CONCRETE (0.1). Threshold 0.75.

**Schema source of truth:** every game adapter prompt (FM, F1, ACC, AC Evo) renders its JSON output shape via `renderAnalystSchemaForPrompt()` from `packages/game-sdk/src/ai/schemas.ts`, so the scorer and the model's instructions stay in lockstep. Per-game prompts still own their own category guidelines and domain rules, but the shape is centralised.

**Running evals:**
```
bun run test:ai                  # runs test/ai-quality.test.ts
bun run ai:baseline              # snapshots scores to packages/test-fixtures/ai-fixtures/baselines/<sha>-<model>.json
```

Both commands require `GEMINI_API_KEY` (or `GOOGLE_GENERATIVE_AI_API_KEY`); they skip cleanly when absent so forks and fresh clones don't flake.

**Adding a fixture:** see `packages/test-fixtures/ai-fixtures/README.md`. In short: export a real lap via `bun run laps:export --ids <id> -o packages/test-fixtures/ai-fixtures/packets/<id>.zip`, then add a matching JSON under `packages/test-fixtures/ai-fixtures/laps/` with an `expected` block pinning _signals_ (corner names, faster lap, setup direction) — not a reference answer. Signals survive prompt iteration; reference answers do not.

**CI:** AI evals are local-dev only. Not gated in CI and not required before shipping.

### Testing

**Read [Tests](docs/contributing/tests.md) before you write, move or delete a test.** It says how to write one and where it goes. In short:

- Regressions, edge cases, error paths and component behavior are unit tests in the package that owns the code.
- Browser tests are smoke tests: one happy path per main user journey. Never add a browser test for a regression, and never make an existing one longer.
- See every new test fail without the behavior it checks.

Read [ADR 0030](docs/adr/0030-test-tiers-and-ci-layout.md) before you change test selection, suites or CI jobs.

Tests live in each workspace's `test/` folder and use Bun's native test runner (`bun:test` with `describe`/`test`/`expect`). Tests that involve packet parsing must initialize game adapters first:

```typescript
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../src/games/init"; // apps/backend/test

initGameAdapters();
initServerGameAdapters();
```

**Known issue**: ACC shared memory tests fail on macOS due to `@libsql/client` module resolution (Windows-only feature).

**Recording fixtures**: new recording-driven tests use dump-mode `.riqdump` fixtures created with `bun run fixtures:create`. Existing `.bin` recordings are kept only for the tests already using them; see [test fixtures](packages/test-fixtures/README.md#fixtures-and-artifacts).

**Where fixtures live:**
- Recordings of any size, and other files of 5 MB or more (source 3D models, demo videos): in the public [SpeedHQ/raceiq-fixtures](https://github.com/SpeedHQ/raceiq-fixtures) repository at the same repo-relative paths. Never commit them here; only small text inputs (`fixture.json` indexes, provenance notes, golden files, setups) stay. The last `.gitignore` block lists them and `packages/test-fixtures/remote-fixtures.json` pins the commit.
- Test runners and scripts download what they need. If a direct `bun test` reports a missing fixture, run the `bun run fixtures:pull "<path>"` command it prints.
- Pulled files are read-only links into a cache shared by all worktrees (`~/.cache/raceiq/fixtures`). Never edit or `chmod` them.
- To add or change one, open a PR in raceiq-fixtures, then update the pin and `.gitignore` block here; see [remote fixtures](packages/test-fixtures/README.md#remote-fixtures).
- A test that builds a fixture name at runtime must be listed in `DECLARED` in `packages/test-support/src/data/fixture-needs.ts`, or the runner will not download it.

### CI/CD
**Mars runner labels:** In GitHub Actions, a `runs-on` list of Mars labels is an OR selector. Use both the Windows and macOS labels when a job must be eligible for either platform; do not create a per-OS matrix unless the job must run once on each platform.
- **Cross-platform CI:** CI scripts and workflow commands must run on Windows and macOS. Prefer Bun/TypeScript and platform-neutral APIs over shell-specific syntax; when shell code is unavoidable, declare and test its shell explicitly.

- **PR/main**: GitHub Actions runs `bun test` and client build (`.github/workflows/build-test.yml`)
- **Release tags**: Windows x64 binary compilation via `.github/workflows/release.yml` — Bun compiles server to `raceiq.exe`, bundles with Vite client output into `raceiq-windows-x64.zip`


### Documentation

User-facing guides live in [user-docs](user-docs/README.md) and are published at getraceiq.com/docs; keep `user-docs/README.md` as their index. Write them for drivers, not developers: short task-first steps, UI labels in bold, and a troubleshooting page per symptom; keep internals, test commands and source maps in `docs/`. Use [docs landing page](docs/README.md) for maintained developer documentation, [architecture overview](docs/architecture/overview.md) for current service, adapter, and data-flow boundaries, and [track curation](docs/contributing/track-curation.md) before changing track metadata or segment geometry.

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
