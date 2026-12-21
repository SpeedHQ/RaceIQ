# Live TTS race-engineer voice — UI plan

Contract: [live-tts-race-engineer-contract.md](live-tts-race-engineer-contract.md). Backend counterpart: [backend plan](live-tts-race-engineer-backend-plan.md).

## Scope

Owned: `packages/live-engineer/ui/**` (audio player, playback session, radio controller/gate, settings section), `packages/live-engineer/contracts/ui-messages.ts`, live-engineer host bindings in `apps/client`, English copy in `apps/client/messages/en.json`, UI tests and the radio Playwright spec.

Excluded: backend engine/routes, voice-pack generation, other locales (translated by the coordinator).

## Tasks

1. Audio player: play a WAV `ArrayBuffer` through the same radio chain as clips (volume, filter, compressor, static, stop).
2. Playback session: live path for `race-engineer` lines with `text` in `live-tts` mode; fallback to clips when the pack is ready, else `failed`/`tts-unavailable`; re-check expiry after synthesis; cancellation aborts the fetch.
3. Controller/gate: voice-pack gate applies only to the clip path.
4. Settings: voice source choice (Recorded clips / Live Pocket TTS), Pocket TTS path field, engine status from `GET /api/live-engineer/tts` (starting / ready / unavailable + reason). Existing shadcn controls; Paraglide copy.

## Verification (acceptance T1–T6)

- Playback-session unit tests: clips mode never calls TTS; live success; live failure → clips fallback; live failure without pack → `tts-unavailable`; spotter unaffected; expiry after slow synthesis.
- Playwright radio spec: live mode with a stubbed `/api/live-engineer/tts` route plays the line and reports `completed`; settings section renders status.
