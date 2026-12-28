# Remove premade Qwen clips — shared contract

Pocket TTS is the only live-engineer voice. Premade Qwen FLAC clips, clip playback and the clip
voice pack are removed. Phrase text stays. The voice pack is repurposed to ship voice-clone samples.

Supersedes the clip parts of [voice-pack gate contract](voice-pack-gate-contract.md) and the
clips/fallback parts of [live TTS contract](live-tts-race-engineer-contract.md).

## C1 Phrase catalog (text only)

- Source of truth: `packages/live-engineer/assets/phrases/catalog.json` (committed, hand-maintained).
- Shape:
  ```ts
  { catalogVersion: string; language: string;
    recipes: { approvalId: string; mode: string; scopeOrDirection: string; segmentIds: string[]; oracleId?: string }[];
    clips: { segmentId: string; spokenText: string; role?: string }[];
    fullLines: { lineId: string; spokenText: string }[];
    oracles: { oracleId: string; text: string; recipeSegmentIds: string[] }[] }
  ```
- No audio fields (path, sha256, durationMs, frames, seed, model, generator).
- `packages/live-engineer/assets/qwen-v3/` is deleted entirely.
- Dev route `GET /api/dev/live-engineer/catalog` returns this JSON. All `/api/dev/live-engineer/audio/*`,
  `/catalog-check` and `/audio/live-engineer/*` static audio serving are removed.

## C2 Voice line message

- `LiveEngineerVoiceLineMessageV3.text: string` is **required and non-empty** for every family
  (race-engineer, opponent-pace, spotter). Guard rejects missing/empty text.
- `segmentIds` stays (phrase identity for dev/replay/analytics); it no longer drives audio.
- Spotter text = `renderSpotter(state).text`; multiple spotter callouts in one line join with a space.
  Chained lap + pace joins lap text and pace text with a space (existing behaviour).
- `LIVE_ENGINEER_AUDIO_CATALOG_VERSION`, `audio-catalog-version.json` and any catalog-version field on
  voice lines are removed.
- Delivery status reasons stay as-is; clients no longer emit `asset-missing`, `decode-failed`
  for clips, or `catalog-mismatch`.

## C3 Voice pack = voice-clone samples

- Archive: `live-engineer-voices-<language>-<packageVersion>.zip`, GitHub release tag
  `voice-pack-<language>-v<packageVersion>` (same repo/tag scheme as today), plus a `.json` sidecar carrying the archive sha256.
- Archive layout: `live-engineer/voices/manifest.json` + `live-engineer/voices/<voiceId>.safetensors`.
- Manifest:
  ```ts
  { packageVersion: string; engineVersion: number; language: string; defaultVoiceId: string;
    voices: { voiceId: string; displayName: string; path: string /* "<voiceId>.safetensors" */; sha256: string; bytes: number }[] }
  ```
- Dev/source root: `packages/live-engineer/assets/voices/` (holds `manifest.json` + `aussie-short.safetensors`).
  Installed root: `<USER_VOICE_PACKS_DIR>/live-engineer/voices`.
- `packageVersion` starts at `2.0.0`; an installed old clip pack (`qwen-v3`) is treated as not installed.
- Status API `GET /api/live-engineer/voice-pack`, `POST /check`, `POST /install` keep their routes and
  status `state` values; any catalog-version fields are dropped.
- TTS engine `--default-voice`: installed pack's default voice when pack is ready, otherwise the embedded
  `aussie-short.safetensors`. Pack becoming ready/changing restarts the engine on next request.

## C4 Settings

- Remove `raceEngineerVoice`. Keep `pocketTtsPath`. Unknown legacy keys in `settings.json` are ignored.
- Live TTS is used whenever the radio is enabled; no clips mode.

## C5 Client playback

- One controller (`RadioPlaybackController`, rewritten on top of the live TTS session/player) plays every
  voice line via `POST /api/live-engineer/tts` with `line.text`. No clip fallback; synthesis failure →
  delivery `failed` / `tts-unavailable`.
- Radio test line synthesizes `fullLines["radio-check"].spokenText` from the phrase catalog
  (or the literal same text) through TTS.
- Removed: `LiveEngineerAudioPlayer`, `LiveEngineerPlaybackSession` clip path, `isVoicePackReady` gate on
  playback, clips/TTS switch in settings and dev pages, Qwen listening/comparison dev controls.

## C6 Bring your own voice

Pocket TTS `export-voice` clones from audio alone; no transcript is needed, so no speech-to-text step.

- `GET /api/live-engineer/voices` → `200 { selectedVoiceId: string; voices: LiveEngineerVoice[] }` where
  `LiveEngineerVoice = { voiceId: string; displayName: string; source: "built-in" | "pack" | "custom" }`.
  Always contains built-in `aussie-short`; pack voices when the pack is ready; custom voices from disk.
  `selectedVoiceId` is the effective voice (falls back to pack default, then `aussie-short`, when the
  saved id no longer exists).
- `POST /api/live-engineer/voices` multipart: `file` (audio: wav, flac, mp3, ogg, m4a; ≤ 25 MB) and
  `name` (1–40 chars). Server saves to a temp file, runs `pocket-tts export-voice <audio> <out.safetensors>`
  (timeout 120 s), stores `<DATA_DIR>/live-engineer/voices/custom/<voiceId>.safetensors` plus
  `custom/voices.json` (`{ voiceId, displayName, createdAt }[]`), deletes the temp audio, selects the new
  voice, and returns `201 LiveEngineerVoice`. `voiceId` = `custom-<slug>-<short random>`.
  Errors: `400 { error: "invalid-audio" | "invalid-name" | "too-large" }`,
  `503 { error: "unavailable", reason: "executable-missing" }`, `422 { error: "export-failed", detail }`.
- `PUT /api/live-engineer/voices/selected` `{ voiceId }` → `200 { selectedVoiceId }`; unknown id → 404.
- `DELETE /api/live-engineer/voices/:voiceId` → 204 for custom voices only (400 for built-in/pack, 404 unknown);
  deleting the selected voice falls back as above.
- Setting `liveEngineerVoiceId: string` (default `""` = automatic). TTS engine `--default-voice` = selected
  custom/pack/built-in voice path; selection change restarts Pocket TTS on next request.
- UI (Live Engineer voice settings): voice select, **Add your voice** (file + name + upload with a busy state
  while exporting), delete for custom voices, hint: 10–30 seconds of clear speech from one person, no music
  or background noise.

## Acceptance

- A1 Spotter, race-engineer and opponent-pace lines all produce `POST /tts` → WAV playback in the app.
- A2 No `.flac` clip assets or `qwen-v3` paths remain (`git ls-files | grep -i qwen-v3` empty).
- A3 Voice-pack build produces the C3 archive from `packages/live-engineer/assets/voices`; install +
  status work against it; TTS uses the installed default voice.
- A4 Dev speech pages list phrases from the catalog and speak them through TTS.
- A5 typecheck, lint, i18n key check and affected tests pass; radio-playback e2e updated to the fake TTS.
- A6 Uploading a short recording in settings creates a selectable custom voice; after selection, synthesized
  lines use it (`--default-voice` points at the custom safetensors); deleting it reverts to the automatic voice.
