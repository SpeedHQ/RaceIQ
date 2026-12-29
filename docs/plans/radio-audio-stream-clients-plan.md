# Race Engineer audio stream: clients plan

Status: approved. Contract: [radio audio stream](radio-audio-stream-contract.md). Companion: [backend plan](radio-audio-stream-backend-plan.md). ADR: [stream radio audio from the backend](../adr/0027-stream-radio-audio-from-backend.md).

## Scope

Two players for the same stream, browser and desktop, and removal of client-side radio logic and the hidden webview. Settings and controls look and read the same; no new copy.

## Owned areas

- `packages/live-engineer/ui/audio/`, `ui/radio/`, `ui/store.ts`, `ui/dev/`
- `apps/client/src/hooks/useWebSocket.ts`, `websocket-url.ts`, `routes/__root.tsx`, `routes/radio.tsx`, `features/settings-host.tsx`, `features/assistant-ui-host.tsx`
- `apps/desktop/src-tauri/src/radio.rs`, `main.rs`, `page_recovery.rs`, `Cargo.toml`
- `apps/e2e/tests/seeded/dash/radio-playback.spec.ts`

Message types come from `live-engineer-core`, owned by the backend plan.

## Browser player

- Schedule packets as `AudioBufferSourceNode`s, as `streaming-speech-player.ts` does. Do not use `AudioWorklet`: browsers offer it only on secure pages, which would break AC-10.
- Discarding late audio means stopping scheduled nodes and restarting at the 40 ms target.
- One module owns the socket, audio context and readiness. It has no store.

## Desktop player

- `cpal` for output and a blocking WebSocket client on its own thread. No async runtime is needed for one socket.
- The audio callback reads a fixed-size ring buffer and never locks, allocates or logs.
- Output sits behind a small trait so E10 can record audio without a sound card.
- Follow the default output device. On a stream error or device change, rebuild the output and report readiness.
- Reconnect with a delay growing from 250 ms to 5 s. Start when the backend URL is known, restart when it changes, and stop on quit, at the same points where `radio::ensure` and `radio::close` are called today.
- Linux builds need the ALSA development package in CI.

## Tasks

1. **Browser player.** Implement connection, direct-port fallback, buffering and readiness. (AC-2, AC-10, EC-2, EC-3, EC-11)
2. **Desktop player.** Implement connection, ring buffer, resampling, channel mapping, device following and reconnecting. (AC-8, AC-9, EC-3, EC-12, EC-13, EC-14)
3. **Radio state.** Drive voice chat's `useCalloutActive` from `live-engineer-radio-state`. (AC-11)
4. **Beep preview.** Call the new route from settings and delete `proximity-beep-player.ts`. (AC-1)
5. **Developer panels.** Play the backend's rendered WAV instead of the browser radio effect. (AC-1)
6. **Cutover.** Delete `RadioPlaybackController`, the line queue, `live-tts-player.ts`, `live-tts-session.ts`, `RadioShell`, `/radio`, the webview code in `radio.rs`, and its mention in `page_recovery.rs`. Keep page recovery for overlays, `streaming-speech-player.ts` for voice chat, and `WEBVIEW2_BROWSER_ARGS` for the overlay. (AC-2, AC-8)
7. **Docs.** Update `apps/desktop/README.md` and add one release note if drivers will notice a difference.

Tasks 1 and 2 are independent and need only the contract types; they can be built against a small fixture server that follows the contract. Task 6 needs the finished backend and passing E8 and E10.

## Risks

| Risk | Response |
|---|---|
| Native audio needs device handling the webview did for us | E10, then E11 on real hardware for each OS |
| New Rust dependencies grow the installer | Report the size before and after |
| Bluetooth output adds its own delay | Same as today; outside AC-5 |

## Verification

`cargo test` for the ring buffer, resampling and channel mapping. Then `bun run typecheck`, client lint, and E8 to E11 from the contract against the real backend. The fixture server is not completion evidence. Also measure desktop memory with and without the radio webview, since saving it is an expected but unmeasured benefit.
