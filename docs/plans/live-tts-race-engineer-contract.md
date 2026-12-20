# Live TTS race-engineer voice contract

> Superseded for voice selection and clip fallback by [remove Qwen clips contract](remove-qwen-clips-contract.md): Pocket TTS speaks every family and there is no clips mode.

Implementation plans: [UI](live-tts-race-engineer-ui-plan.md), [backend](live-tts-race-engineer-backend-plan.md).

## Outcome

Race-engineer callouts can be spoken live by [Pocket TTS](https://github.com/kyutai-labs/pocket-tts), cloned from the RaceIQ reference voice `packages/live-engineer/assets/voices/aussie-short.wav` (WAV copy of `scripts/live-engineer/voices/Aussie-short.flac`, the Qwen clone reference). Recorded voice-pack clips remain the default. Spotter and opponent-pace lines always use clips.

## Settings (shared prerequisite, landed)

|Field|Type|Default|Meaning|
|---|---|---|---|
|`raceEngineerVoice`|`"clips" \| "live-tts"`|`"clips"`|Race-engineer voice source.|
|`pocketTtsPath`|`string`|`""`|Pocket TTS executable. Empty → `pocket-tts` resolved on `PATH`.|

Defined in `packages/runtime-config/settings.ts`, `packages/settings/contracts/index.ts`, `packages/live-engineer/contracts/ui-host.ts` (`LiveEngineerDisplaySettings`) and the client default in `apps/client/src/stores/telemetry.ts`.

## Wire (shared prerequisite, landed)

`LiveEngineerVoiceLineMessageV3` (`packages/live-engineer-core/contracts/engineer-contracts.ts`):

- `text?: string` — present on `race-engineer` lines; the exact spoken transcript (callout `render.text`). Non-empty when present. Absent on `spotter` / `opponent-pace`.
- A chained voice line that concatenates segments of several callouts carries their texts joined with a single space, in segment order.
- `segmentIds` stays required and non-empty, so every line keeps a clip fallback.

`LiveEngineerDeliveryStatusV3.reason` gains `"tts-unavailable"`: live mode, synthesis failed, and no ready voice pack to fall back to.

## HTTP

Both routes live in `packages/live-engineer/server/tts-routes.ts`, mounted with the other live-engineer routes in `apps/backend/src/runtime/live-engineer.ts`. Called from the client through Hono RPC (`client` from `@/lib/rpc.ts`).

### `GET /api/live-engineer/tts`

Reports and warms the managed engine. When `raceEngineerVoice === "live-tts"` and the engine is stopped, the call starts it (non-blocking) and returns `starting`.

```json
{ "state": "ready" }
{ "state": "starting" }
{ "state": "disabled" }
{ "state": "unavailable", "reason": "executable-missing", "detail": "pocket-tts not found on PATH" }
```

`state`: `disabled` (setting is `clips`), `starting`, `ready`, `unavailable`. `reason` only with `unavailable`: `executable-missing` | `start-failed` | `crashed`. `detail` is optional diagnostic text; never shown verbatim as a translated message.

### `POST /api/live-engineer/tts`

Body `{ "text": string }` (1–500 chars, zod-validated). Starts the engine if needed and waits for readiness (bounded, ≤ 20 s cold start).

- `200` `audio/wav` — mono PCM, synthesized in the reference voice.
- `409` `{ "error": "disabled" }` — setting is `clips`.
- `503` `{ "error": "unavailable", "reason": <reason> }` — engine missing, failed to start, crashed, or synthesis failed/timed out (per-request timeout 15 s).
- `400` — invalid body.

## Engine lifecycle (backend-owned)

- Executable: `pocketTtsPath` or `pocket-tts` on `PATH`. Never downloaded or installed by RaceIQ.
- Spawned lazily on first `GET`/`POST` while the setting is `live-tts`: `pocket-tts serve --host 127.0.0.1 --port <free port> --default-voice <reference wav>`. The reference WAV is materialised under `DATA_DIR` so the compiled binary works (embedded asset → real file).
- One process per backend. Readiness = HTTP probe of the serve port. Stopped on backend shutdown and when the setting switches to `clips` or `pocketTtsPath` changes (next request restarts with the new path).
- Crash → state `unavailable/crashed`; the next `POST` retries one start.

## Client playback rule

For a `race-engineer` line with `text` while `raceEngineerVoice === "live-tts"`:

1. Fetch `POST /api/live-engineer/tts` with `text`; decode WAV; play through the existing radio chain (volume, radio filter/compressor, static, stop/preempt, expiry).
2. On any failure (non-200, decode failure): if the voice pack is ready → play `segmentIds` as today; else delivery `failed` / `tts-unavailable`.
3. Live mode does not require the voice pack for these lines; the controller's pack gate applies only when the clip path is used.
4. Delivery statuses are unchanged otherwise: `started` before audio, `completed` after, `muted` when race-engineer radio is off, `expired` past deadline (checked again after synthesis returns).

All other lines (`spotter`, `opponent-pace`, or `clips` mode) keep today's behaviour exactly.

## Acceptance

- **T1** `clips` mode: no TTS request is made; playback identical to today.
- **T2** `live-tts` + engine ready: race-engineer line audibly speaks `text` in the reference voice through the radio chain; statuses `started` → `completed`.
- **T3** `live-tts` + engine unavailable + pack ready: line plays from clips; status `completed`.
- **T4** `live-tts` + engine unavailable + no pack: status `failed`/`tts-unavailable`; queue advances.
- **T5** Spotter / opponent-pace lines never hit TTS in either mode.
- **T6** Settings → Live Engineer shows the voice source choice, Pocket TTS path, and engine status (starting / ready / unavailable with reason); all copy localised.
- **T7** Backend: `GET` returns `disabled` in clips mode; lazy start; `POST` returns WAV from the engine; `503` with reason when the executable is missing; process stopped on mode switch and shutdown.
- **T8** Chained lap lines carry the joined text of every chained callout.
