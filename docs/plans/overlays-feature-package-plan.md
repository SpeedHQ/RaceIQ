# Overlays feature package extraction

## Outcome

All overlay code lives in one feature workspace, `packages/overlays` (`@raceiq/overlays`), following [feature packages](../architecture/feature-packages.md). The app keeps only thin route registration and a host adapter. Behaviour is unchanged, except for the already-landed AC Evo Race starter scaling (the 4K-authored layout scales to the primary monitor).

## Scope

| From | To |
| --- | --- |
| `packages/shared/overlays/{layout,presets,hotkey}.ts` | `packages/overlays/contracts/` |
| `apps/backend/src/overlays/*`, `apps/backend/src/routes/overlays-*-routes.ts` | `packages/overlays/server/` (route factories); app keeps registration in `routes/index.ts` |
| `apps/client/src/lib/overlay-*.ts`, `lib/overlay-widgets/*`, `hooks/useOverlay*.ts`, `components/streaming/**` (overlay parts) | `packages/overlays/ui/` |
| `apps/client/src/routes/overlays.*.tsx` | Stay in app; import from `@raceiq/overlays/ui` through new `apps/client/src/features/overlays-host.tsx` |
| `apps/backend/test/overlays/*`, `apps/client/test/overlay-*`, `apps/client/test/overlay-widgets/*` | `packages/overlays/test/{unit,integration}` |
| `apps/e2e/tests/seeded/live/overlay-layout*.spec.ts` | `packages/overlays/test/e2e/` with `test:e2e` + `e2e:impact` like `lap-replay` |

Excluded: behaviour changes, new features, renaming widgets, non-overlay streaming code that is not overlay-specific (decided per file during discovery; listed in the worker report).

## Approach

1. Discovery (read-only): classify every file in `components/streaming/` and each external importer of the moved modules; list app-internal dependencies used by overlay UI (`@/components/ui`, `@/lib/rpc`, paraglide `m`, stores, dashboard cards).
2. Host bindings: UI-wide dependencies that are app composition (RPC client, translations, game store, navigation) are injected via `overlays-host.tsx`, matching `setups-host.tsx` / `lap-replay-host.tsx`. Browser-safe helpers that other features also need move to existing shared packages (e.g. `@raceiq/frontend-pure`); no forwarding shims.
3. One implementation worker performs the move (importers overlap, so no parallel writers), migrating all callers of `@raceiq/shared/overlays/*` and deleting old paths.
4. Package wiring: `package.json` exports (`./ui`, `./server`, `./contracts`), `turbo.json` (`tags: ["feature"]`), scoped `tsconfig.ui.json` / `tsconfig.server.json`, `test:boundaries`, `tailwind.css` source import in `apps/client/src/index.css`, workspace deps in backend/client manifests, test suite manifests.
5. Docs: list `@raceiq/overlays` in `docs/architecture/feature-packages.md`; `UNRELEASED.md` `### Internal` note.

## Acceptance criteria

- AC1: No overlay implementation remains under `apps/client/src`, `apps/backend/src/overlays`, or `packages/shared/overlays`; no re-export shims.
- AC2: `bun run typecheck` and `bun run lint` pass.
- AC3: Overlays feature boundary check passes (`test:boundaries`); UI entry pulls no server/DB modules.
- AC4: Moved unit/integration tests pass from their new location.
- AC5: Overlay E2E specs (layout, layout preview) pass from the feature package against the real compiled app.
- AC6: each game's Race starter loads scaled for 1920×1080, 2560×1440 and 3840×2160 with every widget on screen (unit test in the feature).

## Edge cases

- Hono RPC typing: server route factories keep inferred types; `AppType` still covers overlay routes (AC2).
- Desktop overlay host channel (`host-channel.ts`) keeps its WebSocket/native lifecycle registration in backend boot (AC4/AC5).
- Settings keys `overlayLayout` / `overlayPresets` stay in `@raceiq/runtime-config`; persisted files remain compatible (no migration).
- Translations: messages stay in `apps/client/messages/` and reach UI through the host binding, as other features do.

## Verification (main session, after worker stops)

`bun run typecheck && bun run lint`, overlays `test:boundaries`, moved Bun tests, `bun run test:e2e --affected` (selects overlays E2E), plus independent reviewer pass on the diff.
