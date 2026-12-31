# Runtime

## Purpose

`packages/backend-core/runtime` owns process orchestration: configuration and filesystem locations, logging, HTTP/WebSocket and UDP listeners, native telemetry-source supervision, desktop integration, update scheduling, and graceful shutdown. `bootServer()` is the server entry point; `apps/backend/src/index.ts` installs console capture before calling it.

## Structure

- `boot.ts`, `startup-jobs.ts`, and `shutdown.ts` define lifecycle ownership and ordering.
- `http-server.ts`, `websocket-manager.ts`, and `udp-listener.ts` own network transport contracts.
- `native-sources.ts`, `source-supervisor.ts`, and `live-readers.ts` supervise Windows-native telemetry readers and expose active readers to diagnostics routes.
- `config/` resolves environment, persisted settings, and development-versus-compiled paths.
- `platform/` contains desktop, credential-store, launch-on-login, tray, and PowerShell integration.
- `update/` owns release discovery, update state, tray/browser notification, and install requests to the desktop host.
- `logger.ts`, `desktop.ts`, `options.ts`, and `dev-studio.ts` provide process-wide runtime facilities.

## Boundaries and invariants

- Boot ordering is intentional: adapters and database state initialize before listeners; HTTP starts before UDP and background jobs; native sources and desktop integration start before maintenance jobs; the ready message is last.
- HTTP port precedence is explicit option, then `SERVER_PORT`, then `3117`. UDP port precedence is explicit option, persisted setting, then `UDP_PORT`, then `5301`. `DATA_DIR` overrides the derived user-data path, while tests refuse an implicit real user-data path.
- HTTP paths remain partitioned: `/ws` is the WebSocket upgrade, `/api` and `/studio-api` dispatch to Hono, production serves bundled assets with SPA fallback, and development may serve public files.
- UDP binds IPv4 on `0.0.0.0` by default, preserves raw recording frames before parsing, and owns its one-second status/flush interval across restarts.
- Native process detection is Windows-only and polls every two seconds. Reader references are cleared before asynchronous stops so one source instance has clear ownership.
- Shutdown stops the compressor first, then settles recorder flush, native-source stop, and recording-mode source stops before exiting. Signal registration and task ordering must not move casually.
- Runtime orchestrates game, database, telemetry, session-capture, tune-sync, route, and shared-data domains; those domains retain their own parsing, persistence, and policy. Cross-domain moves or new shared layers require a separate dependency-cycle pass.
- Update checks preserve the `DEV_FORCE_UPDATE` override, GitHub release metadata, browser/tray notification payloads, and four-hour scheduling. Only the desktop host installs updates; other servers link to the release page, and Docker servers name the image.

## Testing

Focused coverage lives in `packages/backend-core/test/unit/runtime/runtime-options.test.ts`, `packages/settings/test/integration/settings-routes.test.ts`, `packages/backend-core/test/unit/runtime/source-supervisor.test.ts`, `packages/backend-core/test/unit/runtime/update-check.test.ts`, and `apps/backend/test/recording/udp-recording.test.ts`. Network or lifecycle changes also require exercising startup, listener restart, WebSocket connect/disconnect, platform guards, update scheduling, and signal-driven shutdown without changing their order or external contracts.
