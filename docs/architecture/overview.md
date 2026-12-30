# Architecture Overview

RaceIQ is a Bun server and React client built around a shared, registry-based game model.

## System shape

```mermaid
graph LR
  Games[Game telemetry] --> Adapters[Server game adapters]
  Adapters --> Pipeline[Telemetry pipeline]
  Pipeline --> DB[(SQLite + session recordings)]
  Pipeline --> WS[WebSocket]
  API[Hono API] --> DB
  DB --> API
  WS --> Store[Zustand telemetry store]
  API --> Query[TanStack Query]
  Store --> UI[React UI]
  Query --> UI
```

- `packages/shared/` holds neutral telemetry types, game identities, adapter contracts, and mutable registries, with no concrete metadata dependency.
- `packages/backend-core/` (`@raceiq/backend-core`) owns neutral telemetry pipelines, authoritative session computation, persistence, and shared runtime services.
- `packages/capture-formats/` owns persisted capture layouts and codecs without live-reader dependencies.
- `packages/online/` (`@raceiq/online`) owns Online UI, browser-safe contracts, HTTP route factories, account/auth policy, public leaderboard routes, upload delivery, separate Online storage and feature tests. Its `ui/`, `server/` and `contracts/` entry points follow the [feature-package boundary](feature-packages.md); applications inject typed UI and platform services without reverse application dependencies.
- `packages/live-engineer-core/` owns semantic voice triggers, opponent pace and spotter state, rendering, delivery policy, diagnostic replay, and the Live Engineer wire contracts. It depends on shared contracts and telemetry projection, not application transport or persistence. `packages/live-engineer/` is the feature package: voice-pack and dev replay routes (backend injects broadcast and session storage) and the radio, settings and dev-tool UI (client injects a host). Voice audio is a separately installed download, not a bundled application asset.
- `packages/voice-chat/` (`@raceiq/voice-chat`) owns local speech recognition for hands-free AI chat: the listen socket, model routes and recognition worker. The `sherpa-onnx` runtime is not bundled; it downloads on demand with the speech model into `speech-models` under the shared Live Engineer directory (override with `RACEIQ_VOICE_CHAT_MODEL_DIR`). Spoken replies stream from the Live Engineer Pocket TTS engine, and the chat UI lives in `packages/assistant-ui/`.
- Six `packages/game-<id>/` workspaces own backend adapters, parsers, native sources, recorders, and game-local replay helpers.
- Six `packages/game-<id>-metadata/` workspaces own browser-safe adapters, static metadata, and separate Node car/track catalog leaves.
- `packages/game-catalogs/` owns cross-game adapter registration, name/geometry composition, and assembled setup catalogs.
- `packages/game-servers/` owns the list of backend game adapters and reads recordings of any game into telemetry packets. It may depend on game packages; games and foundations may not depend on it.
- `packages/live-engineer-replay-tests/` replays recordings of every game through the Live Engineer and compares the callouts. It does not depend on the backend app.
- `packages/tracks-catalogue/` and `packages/cars-catalogue/` own catalogue UI, server routes, browser-safe contracts and feature E2Es, with explicit public subpaths.
- `packages/race-strategy-core/` owns the server engine and domain contracts for stint analysis/comparison, race planning, pit estimates/history, strategy persistence and recording-backed backfill. It carries no UI or game dependencies, so game packages can depend on it and register it in tests through `@raceiq/race-strategy-core/test-preload`. Backend-core retains source replay and exposes neutral registered strategy ports that this package implements.
- `packages/race-strategy/` owns the race-strategy UI and its host contract, plus the unit, integration and browser tests for the whole feature.
- `packages/client-ui/` owns the shared controls (buttons, dialogs, tables, comboboxes) that the app and feature packages render. It knows nothing about stores, translations, routes or requests; the app supplies its text through `ControlLabelsProvider`.
- `packages/frontend-pure/` owns browser-safe presentation helpers shared across features, including the authoritative live-telemetry view and its focused tests.
- `apps/backend/` composes adapters, API routes, boot orchestration, imports, MoTeC targets, and AI workflows.
- `apps/client/` owns navigation, presentation state, live telemetry rendering, and historical-data queries.
- All live games are read, parsed, recorded and streamed on one live worker (`apps/backend/src/live-worker/`), so a busy main thread does not stall overlays. Its live socket uses a free port next to `3117`; browsers that cannot reach it stay on `/ws`. Set `RACEIQ_LIVE_WORKER=0` to run them on the main thread. See the [live worker contract](../plans/live-telemetry-worker-contract.md).
- Race Engineer radio audio is synthesized, mixed and streamed by the backend's radio worker (`apps/backend/src/radio-worker/`). The desktop app and browsers only play the stream. See the [radio audio stream contract](../plans/radio-audio-stream-contract.md).
- HTTP and WebSocket traffic uses port `3117` by default. Forza and F1 telemetry use UDP port `5301` by default.

For new or extracted product features, follow the [feature package pattern](feature-packages.md): one workspace owns top-level `ui/`, `server/`, `contracts/` and feature tests. Tracks, cars and race strategy implement this convention; dashboard and unrelated features have not been automatically migrated. The app supplies typed host bindings to existing shared controls, hooks, routing and authenticated RPC.

## Current game adapters

Six metadata and backend adapters are available. Metadata adapters are composed by `packages/game-catalogs/src/games/init.ts`; backend adapters are listed in `packages/game-servers/src/index.ts` and registered at startup by `apps/backend/src/games/init.ts`. Both registration lists include iRacing only when the `iracingAdapter` release feature is enabled; the other five adapters are registered unconditionally:

| Game | Internal ID | Ingestion | Route prefix |
|---|---|---|---|
| Forza Motorsport 2023 | `fm-2023` | UDP packet parser | `/fm23` |
| F1 25 | `f1-2025` | UDP packet accumulator | `/f125` |
| Assetto Corsa Competizione | `acc` | Windows shared-memory reader | `/acc` |
| Assetto Corsa Evo | `ac-evo` | Windows shared-memory reader | `/ac-evo` |
| iRacing | `iracing` | Windows SDK/shared-memory source | `/iracing` |
| Le Mans Ultimate | `lmu` | Windows `LMU_Data` shared-memory source | `/lmu` |

Each shared `GameAdapter` owns identity, route prefix, telemetry capabilities, coordinate conventions, and car/track resolution. Each server `ServerGameAdapter` adds parsing and parser-state contracts, runtime policy, a lap-detector factory, and analysis context. Source lifecycle is composed separately: `apps/backend/src/runtime/native-sources.ts` supervises native readers, `live-readers.ts` holds their active instances, and `udp-listener.ts` receives UDP frames.

Track geometry (boundaries, outlines, lengths, maps) is served per game by a `TrackGeometryProvider` on `ServerGameAdapter.trackGeometry`; server consumers resolve it only through `getTrackGeometry(gameId)` in `packages/tracks-catalogue/server/track-geometry.ts`. Geometry and parsed positions share one canonical frame (real-world handedness, X right, Z down); extractors and parsers own each game's mirroring quirk, so no loader, projection or renderer flips coordinates. See [track data](../../packages/shared/data/tracks/README.md#coordinate-frame).

### Game asset packs

Release builds do not contain track maps and car images. `packages/tooling-build/src/build/asset-packs.ts` builds one zip per game and removes the same files from the build. `packages/backend-core/runtime/asset-packs/` downloads the zips of the shown games into `<data directory>/asset-packs`. Read these files only through `gamePackFile` or `gameTrackSvgFile` in `packages/shared/platform/runtime/asset-packs.ts`; both return `null` while a file is missing. Cache results with `createPackCache`, so a newly installed pack is used without a restart. Source, Docker and local builds have no manifest and read the bundled files. See [ADR 0034](../adr/0034-game-asset-packs-in-the-data-directory.md).

## Telemetry data flow

1. UDP sources enter through `apps/backend/src/runtime/udp-listener.ts`; native sources enter through their adapter-owned readers.
2. Adapter parsing produces typed `TelemetryPacket` values with world positions in the canonical frame.
3. `packages/backend-core/telemetry/live-pipeline.ts` applies coordinate normalization, lap detection, sector and pit tracking, track calibration, persistence callbacks, and live broadcast.
4. Completed sessions and laps are stored in SQLite; raw telemetry is retained through game-specific recording paths for replay and reprocessing.
5. `packages/backend-core/runtime/websocket-manager.ts` broadcasts live telemetry to `packages/client-platform/src/stores/telemetry.ts`.
6. React components render live state from the store. Historical and administrative data comes through typed Hono RPC and TanStack Query.

## Persistence and API

`packages/db/schema.ts` is the typed schema reference. Runtime migrations are embedded in `packages/db/migrations.ts` and applied at startup. `apps/backend/src/routes/index.ts` composes feature route modules under `/api`; the client uses typed clients from `packages/client-platform/src/rpc/client.ts` rather than untyped fetch calls.

## RaceIQ Online lap imports

`@raceiq/online/contracts` is the browser-safe DTO/port export. Feature UI and server implementations live in `packages/online/ui/` and `packages/online/server/`. The client host supplies shared controls, translations, navigation and typed Hono RPC; the backend host supplies shared persistence/capture services, OS keystore, callback ingress and worker lifecycle. HTTP route factories belong to the feature and remain composed into the application's inferred Hono RPC type. The dedicated worker owns the active account service and delivery coordinators; the main process holds only the typed proxy. The app reads authenticated, car-specific leaderboards using exact native catalog selectors. The existing public-sharing consent gate controls in-app leaderboard access; authenticated cloud imports use the current account's bearer token. Browser entry points do not reach server storage or Effect runtime modules.

The Online feature's cloud-lap import controller owns queued activation intents and progress. Windows protocol activation and the leaderboard action share this controller through host bindings. `server/session-capture/cloud-lap-import.ts` remains the shared publication service: it bounds and streams ZIP downloads, rejects redirects, validates manifest v2 and archive/container safety, and deduplicates by configured service origin and cloud lap ID. Publication shares the capture-maintenance lock and uses a durable recovery journal; boot recovers interrupted publication before accepting imports.

The authenticated service manifest is authoritative for the committed lap identity, integer-millisecond timing, validity, timestamps, and original selectors. Structural admission validates retained frame windows and decoder-context boundaries without running lap detection or deriving new timing. The current capture format has no independent processed-lap selector table; container validation does not independently certify the service's logical-lap claim. Manually supplied ZIPs do not enter this trusted path.

Imported sources store author identity, service provenance, and optional opaque setup attachments with `ownership='others'`. They are excluded from own statistics and stale-capture reprocessing. The client polls global import state, resumes authentication-bound intents, and opens the exact registered replay once per activation.


## SQLite dashboard read model

SQLite migration v64 persists capture-derived dashboard evidence and a `capture_ready` gate. The revision-checked publication model is implemented by `packages/backend-core/db/dashboard-summary-queries.ts`; `DASHBOARD_PROCESSOR_VERSION` is 5. Source mutations mark durable per-session work state, while publication replaces derived contributions only when the source revision observed by the candidate is still current.
Migration v65 idempotently restores a missing `dashboard_backfill_cursor` table and its singleton row on existing databases, preserving any cursor already present.

The backend starts `startDashboardProcessor()` during runtime boot and awaits its stop during graceful shutdown. Its resumable keyset backfill cursor, capture readiness, dirty flags, and retry schedule live in SQLite. The worker publishes metadata before expensive capture facts, streams one session capture through the game parser without constructing another lap detector, yields after each batch of 25 sessions, and persists retry timing/error codes after failures. Pending evidence remains distinct from unavailable evidence; incomplete capture work is not published as complete. A session summarised before its game's asset pack is installed has no track length; installing the pack makes the processor read its capture again.

Live recording and import pipelines publish observed facts from their existing packet-processing pass. A completed-capture checkpoint makes those facts eligible for publication; file lifecycle changes explicitly invalidate or safely preserve them. Capture fingerprints describe parsed record content, independent of file size or modification time, so lossless compression does not change content identity.

`GET /api/dashboard` validates a half-open `from`/`to` UTC instant interval (maximum 366 days); optional `X-Game-Id` selects metrics while `cards` remain all-game totals. Calendar aggregation uses fixed 86,400,000 ms UTC days; browser-local timezone affects presentation only. Dashboard reads include only exact `ownership='mine'`, return at most ten recent allow-listed sessions, and never include raw capture paths or provenance. `GET /api/dashboard/sessions/:id/recap` requires `X-Game-Id`, returns only an exact-mine session for that game, and uses persisted facts without capture access. Generic `/api/sessions/:id/recap` covers any ownership and also reads only persisted facts; weather and native sector starts come from the dashboard summary that background capture processing maintains. When that summary is missing or outdated the recap sets `evidencePending`, and `/api/sessions/:id/recap/evidence` parses the lap captures instead, so clients request it only then.

Older entity totals use maintained UTC monthly rollups. The latest 30 days relative to the later of wall clock and request end remain at daily grain; only complete UTC months before that cutoff and wholly inside the requested interval use monthly rows. Historical whole-month requests therefore use monthly grain too. Disjoint indexed daily ranges exclude the superseded daily interval; exact partial-day source edges complete the request without double counting. Publication subtracts old and adds new day/month contributions in one revision-checked transaction, including edits, deletion and ownership changes. Migration v67 backfills monthly counters and stable pooled moments from retained day aggregates; source rows, recordings and daily detail remain unchanged. Favourite session counts deduplicate published boundary/interior members and include disjoint dirty members after canonical identity decoding. Calendar values remain UTC; clients may format labels in browser-local time.

Dashboard upgrades also repair historical databases whose recorded migration version predates the expanded projection schema. Versions 67–69 restore missing projection dependencies and canonical source-index maintenance before monthly backfill. Only an incomplete schema invalidates disposable dashboard projections; source sessions, laps, results, recordings, and retry history remain intact. Coverage stays pending until affected summaries are republished. Databases with complete schemas retain their existing summaries and day aggregates.

Successful dashboard summary publication broadcasts `{ type: "dashboard_updated" }` to invalidate period and recap queries; rapid publications are coalesced. `getDashboardSessionRecap()` is the capture-free query behind the dedicated route.

The processor resumes version-driven metadata and capture backfill from its persisted cursor; coverage reports pending or unavailable facts rather than claiming completion. Rebuilds operate on disposable derived summaries and preserve source sessions, laps, and recordings. Migration adds SQLite indexes and summary storage; allow for database-file growth during upgrade/backfill. There is no separate operator-facing rebuild command.

Phase 5 benchmark entrypoints use isolated fixtures and never target the application database:

- `bun apps/backend/test/benchmarks/dashboard-read-model.bench.ts` measures the active-user baseline: 120 stored laps and 12 sessions/week, approximately three driving hours at 90 seconds/lap, over two years (12,480 laps/1,248 sessions). Games are interleaved with skew; recurring car/track identities and excluded ownership remain present. Reports include each period's exact UTC bounds and source-counted stored/mine laps and sessions outside the timed samples. These assumptions are not observed production usage.
- Add `bench-archive-100k` or `bench-archive-1m` to that command for archive stress. Those counts describe total stored history, not weekly activity; high-cardinality identities and a 500-lap recap session remain in the archive profiles. The default recap uses ten laps. Latency, memory, SQL and payload budgets are unchanged; failed scopes retain measurements and the runner exits nonzero.
- `bun apps/backend/test/benchmarks/dashboard-read-model-smoke.ts` retains the original archive and adversarial-boundary correctness shapes.
- `bun apps/backend/test/benchmarks/dashboard-contention.bench.ts --output=.omp/evidence/sqlite-dashboard/<unique-run>.json` measures actual recording/backfill; output is required. Default history is the active-user baseline, with a 120-lap/12-session small comparison. For archive stress, specify `--profile=archive-stress --laps=1000000 --sessions=100000`. The committed real recording fixture is `packages/test-fixtures/artifacts/sessions/fm-2023-2026-04-09T21-55-03-186Z.bin.gz`. Cadence or isolated finalization proof alone does not establish full recording/backfill acceptance.


## Boundaries

- Server is authoritative for telemetry-domain state such as lap boundaries, sector timing, pit estimates, and persisted session results.
- Client may own presentation state, but must not duplicate authoritative telemetry calculations. See [Frontend contribution guide](../contributing/frontend.md).
- Game-specific behavior belongs in registered adapters. Shared consumers resolve the active game instead of falling back to `fm-2023`.
- Pipeline dependencies are injected through `DbAdapter`, `WsAdapter`, and session-recorder adapters so focused code can use real, null, or capturing implementations.
- Intended dependency direction: foundation workspaces (`shared`, capture formats, backend core) remain independent of games and application composition; game packages should depend on foundations rather than sibling games, application, tooling, or client. Current game adapters also import assembled geometry/catalog helpers from `packages/game-catalogs/` (for example, `packages/game-fm-2023/src/index.ts`); this is an existing composition exception, not a requirement for new adapters.
- Tests live beside their workspace owners. `packages/frontend-contract-tests/` owns backend-era tests that consume frontend contracts without adding frontend dependencies to backend production packages.

## Related architecture

- [Driver corner analytics](driver-corner-analytics.md)
- [Lap detection](lap-detection.md)
- [Lap telemetry cache](lap-cache.md)
- [Race results](race-results.md)
- [Setup Engineer](setup-engineer.md)
- [Telemetry recording](telemetry-recording.md)
- [LMU recording decision](lmu-recording.md)
