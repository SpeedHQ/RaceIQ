# Development

## Requirements

- [Bun](https://bun.sh)
- Windows for native ACC, AC Evo, and iRacing telemetry capture

## Install and run

Development retains its existing network listeners, including Vite and the configured Portless proxy mode. See [network access](../operations/dashboard-access.md) for browser origin restrictions and optional passwords. UDP telemetry is unaffected.

```bash
bun install
cd client && bun install && cd ..
bun run dev
```

`bun run dev` shares one Portless proxy at `http://raceiq.localhost:1355` (main checkout). Linked Git worktrees get URLs of form `http://<branch>.raceiq-<worktree-id>.localhost:1355` (Portless prints exact URL); stable path-derived ID keeps even detached worktrees or branches with same short name distinct. Run `bun run dev` in each worktree concurrently. Backend HTTP ports are allocated per invocation; all dev servers listen for UDP telemetry on `5301` by default, matching Forza's default Data Out port. Vite also uses a Portless-assigned port. Each worktree stores development data in its own `./data` directory.

Standalone `bun run dev:server` defaults to HTTP/WebSocket port `3117`, Vite alone defaults to `5173`, and UDP telemetry defaults to persisted settings (`5301` initially). `bun run dev` overrides persisted UDP settings with port `5301`; set `RACEIQ_DEV_UDP_PORT` to override it. Multiple concurrent dev servers cannot all bind the same UDP port.

Set `SERVER_PORT` to override automatic backend port selection or `DATA_DIR` to override development data location. Use `bun run dev --onboarding false` to bypass onboarding without changing persisted settings.

## Seed a disposable database

Populate `DATA_DIR` with representative committed telemetry and demo records:

```bash
bun run db:seed
```

Useful variants:

```bash
bun run db:seed --clean
bun run db:seed --reset
DATA_DIR=.data-dev bun run db:seed
DATA_DIR=.data-dev bun run db:seed --clean
bun run db:seed --games fm-2023,acc,ac-evo,iracing
bun run db:seed --force
bun run db:seed --no-cache
```

Seed is idempotent. Seeded sessions retain live `source` metadata (`NULL`); seed ownership is tracked in notes for `--reset`. Stop the server before running `--clean`: it deletes the database, SQLite sidecars, and dashboard access marker, then recreates the schema and reseeds. This resets dashboard passwords, network settings, and login sessions; configure dashboard access again on startup. Other files in `DATA_DIR` remain intact. Use a disposable `DATA_DIR` because this is destructive. `--reset` replaces seeded rows only. Without `--force`, seed refuses to mix demo data into a database containing captured user data.

A default seed (every game, no fixture overrides) into a `DATA_DIR` without a database is cached under `node_modules/.cache/raceiq-db-seed/`, keyed by the seed's code and fixtures. Later seeds with unchanged inputs restore that snapshot, including after `--clean`, and only rebuild the LMU opponent index. A snapshot holds no chat memory: a restore keeps the `chat-memory.db` already in `DATA_DIR` and adds the demo chats to it, as an import does. Capture files are hardlinked where the volume allows. Pass `--no-cache` to import the fixtures instead; CI never uses the cache.

Seeded laps include explicit demo-driver attribution so they appear on the personal dashboard. Running `bun run db:seed` again repairs missing attribution on existing seed-owned demo rows without reimporting recordings. This synthetic evidence remains local: seeding does not assign native capture origin, an account owner, or original activity identity, and it does not replace existing driver evidence or attribute real recordings. Session-duration attribution remains unavailable unless the recording provides it.

## Local Online services

Source development disables RaceIQ Online by default. It does not use the hosted production API, hosted authentication defaults, or production credentials from the OS keystore. Offline telemetry, recordings and the local dashboard remain available.

To connect source development to a local Online API or the approved development tunnel, with a local or explicitly selected hosted authentication provider, configure all three values together:

```dotenv
RACEIQ_DEV_ONLINE_ORIGIN=https://raceiq-dev.snazzie.space
RACEIQ_DEV_AUTH_ORIGIN=https://<your-supabase-project>.supabase.co
RACEIQ_DEV_AUTH_PUBLISHABLE_KEY=<development authentication publishable key>
```

`RACEIQ_DEV_ONLINE_ORIGIN` must be an HTTP(S) literal loopback origin or exactly `https://raceiq-dev.snazzie.space`; production API, arbitrary remote origins, and modified tunnel URLs are rejected. `RACEIQ_DEV_AUTH_ORIGIN` must be an HTTPS origin without credentials, path, query or fragment. It may be a local auth service or explicitly configured hosted provider such as the existing Supabase project. No hosted auth origin or key is supplied by default. Partial configuration and redirects outside the configured API/auth origins are rejected. Development credentials use an ephemeral keystore and never reuse the production OS credential entry.

Desktop API requests declare `X-RaceIQ-Client-Environment: development`. The Cloud API rejects these requests by default with `development_client_forbidden`; enable `ALLOW_DEVELOPMENT_CLIENTS=true` only on the local Cloud service. This is an environment policy, not proof that a client binary is unmodified.

LMU tests and recordings are owned by `packages/game-lmu/test/`; fixtures live in
`fixtures/sessions/` and `fixtures/laps/`. Default LMU seeds omit the broken
Spa recording and retain the complete 22 October multiplayer recording:
30,957 native frames stored as one sparse gzip stream in five numbered byte
parts, each below 100,000,000 bytes. The seed streams the recording and validates
lap splits before importing. Native v2/v3 seeds retain player and opponent data
separately; compact v1 fixtures use offline sparse storage. Screenshot seeds
exclude the large multipart capture
and use bounded fixtures instead. Existing seeded databases remain no-ops; use
`--reset` in a disposable database to include new fixtures.

`packages/game-lmu/test` is nested workspace `@raceiq/game-lmu-tests`: actual
unit cases use `unit/`, backend integrations use `e2e/backend/`, recording
E2Es use `e2e/recordings/`, and browser specs use `e2e/browser/`. The runtime
SDK retains strict game boundaries; the child declares cross-layer test
dependencies. Existing commands remain:

```sh
bun run --cwd packages/game-lmu/test test:unit
bun run --cwd packages/game-lmu/test test:integration
bun run --cwd packages/game-lmu/test test:recording
```

Direct owner-runner selection uses `--package @raceiq/game-lmu-tests`.


## Database changes

`packages/db/schema.ts` is the typed schema reference. Runtime migrations come from the embedded SQL list in `packages/db/migrations.ts`.

1. Update `packages/db/schema.ts`.
2. Append the next migration to `packages/db/migrations.ts`.
3. Keep schema and migration behavior aligned.

`bun run db:push` and `bun run db:generate` are development/introspection tools; production startup uses the custom migration runner.

## Common commands

```bash
bun run dev:server
bun run dev:client
bun run build
bun run lint
bun run test
bun run test:all
```

### Data, AI and track tools

```bash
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

Backend type checking uses `bun run --cwd apps/backend typecheck`. It forces a full composite check rather than trusting incremental state: TypeScript 7.0.2 produced a locationless TS2589 on incremental runs while fresh checks passed. No diagnostics are disabled.

## Shared Turbo cache

Outside GitHub Actions, `postinstall` runs `scripts/dev/turbo-cache.ts`, which writes the gitignored `.turbo/config.json` so every worktree shares one Turbo cache at `<os tmpdir>/turbo-cache` (macOS `$TMPDIR`, Linux `/tmp`, Windows `%TEMP%`). Entries are keyed by task hash, so worktrees never overwrite each other's results. CI (`GITHUB_ACTIONS` set) keeps `turbo.json`'s `.turbo/cache` for `actions/cache`. Set `TURBO_CACHE_DIR` to override. `bun run turbo:clean` deletes the shared cache immediately.

## Git hooks

`bun install` installs the hooks in `lefthook.yml`. A commit checks locale message keys, generated catalogs, types, test ownership and lint. A push with code changes also runs the unit tests of the affected packages. Try them without committing or pushing:

```bash
bunx lefthook run pre-commit
bunx lefthook run pre-push
```

## Effect scheduled work

Effect 4 is used by backend-core for scheduled recording maintenance and by backend tests for virtual-clock coverage. Dependencies are declared in the workspace: `effect` in `server` (runtime), `effect` in `apps/backend` (test-only `TestClock` usage), and root `@effect/tsgo` for compiler diagnostics. Install or refresh workspace dependencies with:

```bash
bun install
```

The workspace dependency commands used to introduce or update this setup are:

```bash
bun add --cwd server effect
bun add --cwd apps/backend --dev effect
bun add --dev @effect/tsgo
```

Review the resolved versions and lockfile when updating; examples must match the installed major version.

Installed versions: Effect 4.0.5, TypeScript 7.0.2, and `@effect/tsgo` 0.53.0. The inherited `tsconfig.base.json` plugin entry `{ "name": "@effect/language-service" }` is the plugin identifier consumed by `@effect/tsgo`; it is not the legacy language-service package.

Run both Effect diagnostics and the repository's native TypeScript checks:

```bash
bun run effect:check
bun run typecheck
```

The compiler patch integration was not retained: patched TypeScript 7 build mode produced TS2589. `effect:check` uses standalone `effect-tsgo diagnostics --project packages/backend-core/tsconfig.json`; native typecheck remains enabled. Root `postinstall` continues to run `lefthook install`.

Do not treat the old Effect language-service compiler patcher or the local v4-beta reference checkout as installed API authority. Check examples against dependencies resolved by this repository. Optional editor integration is documented in the [official tsgo guide](https://github.com/Effect-TS/tsgo); no editor-specific configuration is required here.

For scheduler ownership, retention ordering, and rewrite invariants, see [Scheduled recording maintenance](scheduled-recording-maintenance.md).

For telemetry captures and imports, see [Telemetry recordings](telemetry-recordings.md). For test-process leaks, see [Test troubleshooting](test-troubleshooting.md).
