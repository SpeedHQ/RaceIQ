# Development Scripts

Start local development services.

| Command | Purpose |
|---|---|
| `bun packages/tooling/dev/tauri.ts [--onboarding <value>] [--dump <game-id>]` | Start Vite and the Tauri debug host; the host runs the watched backend from source and loads the dashboard from Vite with production React and no devtools, or launches the unwatched dump-only backend when `--dump <game-id>` is set. `bun run dev:tauri:dump` is the LMU dump shortcut; use `bun run dev:tauri --dump <game-id>` for other games. Data lives in the worktree's `data/` directory, shared with `bun run dev` and `bun run db:seed`; set `RACEIQ_DESKTOP_DATA_DIR` or `DATA_DIR` to use another one. |
| `bun packages/tooling/dev/dev.ts [--onboarding <value>]` | Share portless proxy, assign backend port, and start watched server and client. Linked worktrees also receive separate UDP ports. |
| `bun packages/tooling/dev/dump.ts <game-id>` | Start an unwatched dump-only backend and client; await cooperative recorder shutdown on Ctrl+C. Used by all `dev:dump:*` commands after proxy startup. |
| `bun clean` | Delete the repository-local `data/` directory, including databases, settings, logs, and captures. Stop development services first. Ignores `DATA_DIR` overrides; safe to repeat when the directory is absent. |
| `bun packages/tooling/dev/dev-proxy.ts` | Start shared HTTP portless proxy on port `1355` without stopping existing proxy. |
| `bun mastra:studio` | Connect Studio to this checkout’s running `bun dev` backend. No Studio settings are required. For a standalone backend, set `SERVER_PORT` to its listening port. |
| `bun run --cwd packages/client-platform i18n:compile` | Generate production Paraglide message modules and declarations in `packages/client-platform/src/paraglide`, or reuse validated output. Tests and builds read this output; the dev server reads its own copy in `packages/client-platform/project.inlang/.cache/dev-output`, so compiling never disturbs a running dev app. |

Inputs: optional onboarding override, `SERVER_PORT` for a fixed backend port, `PORT` for Mastra Studio, and local source/dependencies. Outputs: inherited child-process logs and exit status from development process. Portless provides `http://<branch>.raceiq-<worktree-id>.localhost:1355` for linked worktrees (actual URL printed at startup) and `http://raceiq.localhost:1355` for main checkout.

`bun dev` points the backend's Mastra storage at `<DATA_DIR>/mastra-model-evals.db` (`DATA_DIR` defaults to `data/`), the same store model-eval commands write. Studio connected to that backend shows saved datasets and experiments under Evaluation. Set `MASTRA_STORAGE_URL` before both commands to use another store. Standalone backends and production builds keep in-memory Mastra storage unless `MASTRA_STORAGE_URL` is set.

Startup does not open a browser automatically. Open the printed Portless URL manually when needed.

Dump launchers must not use `--watch` or force-kill the backend process tree. Backend boot announces `{ "type": "shutdown-ready" }` on its inherited IPC channel after ingress owners are registered. The launcher sends `{ "type": "shutdown" }` on Ctrl+C or client exit, waits for backend finalization and exit, then stops the client. Early Ctrl+C waits for readiness rather than losing the shutdown request. Finalization failures propagate as nonzero exit; LMU reports the absolute saved BIN path and frame count only after successful file close. Normal `bun dev` watching is unchanged.


Vite listens on `127.0.0.1` for Portless. The launcher reads only saved network configuration from the running server's data directory and supplies selected listener addresses to Vite; additional TCP listeners bind those specific IPs and forward HTTP/WebSocket traffic to Vite. Both launchers load `.env.development`, so `DATA_DIR` and explicit `SERVER_HOST` overrides agree. Existing wildcard configurations expand to current interface addresses. Unselected interfaces do not get listeners, and a failed bind stops startup rather than broadening access. Localhost must remain selected for Portless development; otherwise startup fails. Restart the full development command after changing network interfaces. Sharing links use the actual dashboard port. Explicit `SERVER_ALLOWED_ORIGINS` must include that origin for LAN development requests.

Database migrations validate both version numbers and names. A `Migration history conflict` means the database was provisioned by a different migration history; restarting will not repair it. Use the matching build or restore a compatible backup. For disposable local data, stop the backend and move `data/app.db`, `data/app.db-wal`, and `data/app.db-shm` together into a backup directory before running `bun dev` again. Keep `settings.json` and `sessions/` if needed; recordings remain on disk, but a fresh database does not retain their session rows, annotations, or setup links.

Migration identities are append-only: never renumber or rename applied migrations. When merging branches, assign unused versions to unpublished migrations before provisioning a database. Duplicate versions, unknown stored versions (including versions newer than this build), and stored-name conflicts fail before pending upgrades run.

Translation build reuse hashes message files, project settings, dependency lockfile, installed compiler version, and generation options. Every generated file is validated before reuse; missing, modified, or obsolete output triggers staged regeneration. Failed compilation preserves the previous valid output. Development watching keeps its separate locale-module profile.

Paraglide generates JavaScript without its in-process TypeScript declaration pass. The installed `@effect/tsgo` compiler then emits declarations for both profiles, preserving typed message inputs and locales without enabling `allowJs` in the client. The development launcher terminates its preparation, watcher, and Vite children on exit. The translation watcher also shuts down its active compiler and exits on signals or POSIX parent loss.

Boundary: development orchestration and generated translation preparation. Release packaging remains under `packages/tooling-build/src/build/`; scripts here do not modify application service configuration.

Focused verification: run each command from repository root and confirm child process startup, inherited output, and non-zero propagation on failure.
