# Game installation settings contract

[UI plan](./game-installs-ui-plan.md) · [Backend plan](./game-installs-backend-plan.md)

Scope: all IDs in `shared/games/ids.ts`. Show an install folder for every game, including feature-gated adapters; visibility switches continue to respect adapter availability. Only EVO and F1 25 currently use their saved paths for Replay and Spectate. Detection checks known installation markers, not whether a game is running.

## Boundary

`GET /api/replay/game-installs/{gameId}` returns `200` and `{ directory: string | null, source: "automatic" | "manual" | null, detected: boolean }`. For example, `{ "directory": "D:\\Games\\F1 25", "source": "manual", "detected": true }`. A missing automatic install returns `{ "directory": null, "source": null, "detected": false }`. A missing saved folder retains its path and manual source with `detected: false`. Unknown game IDs return `404`.

`PUT` on the same path accepts only `{ directory: string | null }`. An absolute local game root selects it; `null` clears it and resumes automatic detection. Success returns the same shape after durable storage. Invalid paths and malformed bodies return `400` with `{ code: "INVALID_DIRECTORY", error: string }`; a storage or worker failure returns `503`. Reads and writes follow existing dashboard authorization and scene local-request checks; writes also require the matching browser origin and existing session CSRF when applicable. Responses are not cached. Remote callers receive `403` and no paths after dashboard authorization.

Manual selection takes precedence over existing environment overrides and Steam or known local paths. A stale manual folder does not silently switch to another install. EVO checks `content.kspkg`; F1 checks the existing tracks directory or McLaren ERP. Other games validate known executable locations. Replay shares the EVO and F1 selections, preserves existing missing-asset fallbacks, and expires resources tied to older selections. Keep saved EVO and F1 keys unchanged in the private `USER_DATA_DIR` file so upgrades preserve selections and general settings do not disclose paths.

Browse uses existing `POST /api/storage/select-directory` contract with `{}` or `{ directory: string }` and returns `{ directory: string | null }`; null means cancel. The result fills the same input as typed entry. Only explicit Save changes selection. If the native picker fails, typed entry stays available.

## Acceptance and E2E ownership

Integration owner: feature implementer. Extend Playwright Settings coverage; use real dashboard, backend, scene worker, data directory, and temporary filesystem fixtures. Do not intercept install or replay requests.

| ID | Setup and action | Observable result |
| --- | --- | --- |
| GI1 | Start an isolated dashboard with an existing automatic override fixture for EVO and an absent F1 override fixture. Open Settings → Games and toggle F1 visibility. | EVO shows Found and has its root in the folder input with Save disabled. F1 shows Not found and an empty input. Each install UI shares a row with its game’s working visibility switch; other games retain visibility switches. Supplement with a controlled Steam-library discovery check. |
| GI2 | Enter a relative path and a wrong absolute root, then a valid F1 root with a tracks fixture. Save and reload. | Invalid selections show a folder error and do not persist. Valid selection shows the path in the input and manual status after reload; requesting a missing track changes from install-unavailable to layout-missing, proving Replay uses it. |
| GI3 | Remove the selected fixture; reload, then clear the selection. | Row shows Not found; stale path stays in the editable input. Clear restores the automatic badge and input value. |
| GI4 | On a desktop host, open Browse, cancel, then pick a valid folder and save. | Cancel leaves the input unchanged; selection fills it without saving, then Save persists it. Where no desktop picker is available, verify failure leaves typed entry usable and report native-dialog verification limits. |
| GI5 | Call the real server through a localhost alias that fails the installed-scene trust check. Open Games there; attempt a write from the untrusted surface. | No folder paths or controls appear there, and the API rejects the write without persisting it. |
| GI6 | Open Games with experimental adapters off. Save a temp ACC folder containing its executable marker, then reload. | Every known game has a folder field; ACC keeps the manual path in its own input. Feature-gated games have no visibility switch unless enabled. The other rows retain their own install state. |

Run and record GI1–GI6 after implementation. Report any unexecuted scenario separately.
