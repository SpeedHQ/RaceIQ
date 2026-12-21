# Live TTS race-engineer voice — backend plan

Contract: [live-tts-race-engineer-contract.md](live-tts-race-engineer-contract.md). UI counterpart: [UI plan](live-tts-race-engineer-ui-plan.md).

## Scope

Owned: `packages/live-engineer/server/tts-*.ts` (new), `packages/live-engineer/server/index.ts`, `apps/backend/src/runtime/live-engineer.ts` (route mount, shutdown hook), `packages/live-engineer-core/src/live-engineer-voice-engine.ts` (chained text), `packages/settings/server/settings-routes.ts` (only if the patch schema needs the new fields), backend/server tests.

Excluded: client code, voice-pack generation, Qwen pipeline, installing Pocket TTS.

## Tasks

1. Engine manager (`tts-engine.ts`): resolve executable (`pocketTtsPath` or `PATH`), materialise reference WAV under `DATA_DIR`, spawn `pocket-tts serve` on a free loopback port, readiness probe, state machine (`disabled` / `starting` / `ready` / `unavailable` + reason), stop on mode/path change and shutdown, one restart attempt after crash.
2. Routes (`tts-routes.ts`): `GET` / `POST /api/live-engineer/tts` per contract; forward text to the engine's `/tts` using the default voice; return `audio/wav`; bounded timeouts.
3. Mount routes so `AppType` exposes them to Hono RPC; stop the engine on backend shutdown.
4. Voice engine: chained lap lines carry joined `text` (contract T8).

## Verification (acceptance T1, T5, T7, T8)

- Route test with a fake `pocket-tts` executable (tiny script serving `/tts` with a WAV) covering lazy start, `disabled`, `executable-missing` → `503`, WAV pass-through, stop on mode switch.
- Voice-engine test: race-engineer line carries `text`; spotter does not; chained lap joins texts.
- Real end-to-end with the Pocket TTS Windows binary run by the coordinator at integration.
