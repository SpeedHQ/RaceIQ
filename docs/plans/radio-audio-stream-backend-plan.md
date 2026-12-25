# Race Engineer audio stream: backend plan

Status: approved. Contract: [radio audio stream](radio-audio-stream-contract.md). Companion: [clients plan](radio-audio-stream-clients-plan.md). ADR: [stream radio audio from the backend](../adr/0027-stream-radio-audio-from-backend.md).

## Scope

Everything the contract assigns to the backend, plus the shared message types. Not included: browser and Rust playback, or removing the webview.

## Owned areas

- `packages/live-engineer-core/contracts/`: audio stream message types and constants. This plan is the single owner; clients import them.
- `packages/live-engineer/server/radio/` (new): line queue, radio effect, mixer, pacing, client selection
- `apps/backend/src/radio-worker/` (new): worker entry, host and audio socket
- `packages/live-engineer/server/radio-routes.ts`, `tts-engine.ts`
- `packages/backend-core/runtime/websocket-manager.ts`, `packages/backend-core/telemetry/live-pipeline.ts`
- `apps/backend/src/live-worker/`, `apps/backend/src/runtime/http-server.ts`, `http-access.ts`, `live-engineer.ts`
- `packages/settings/server/settings-routes.ts`: greeting trigger only
- Worker entry lists in `packages/tooling-build/src/build/` and `packages/tooling-data/src/data/seed-fixture-key.ts`

## Design

```mermaid
flowchart LR
  live["Live worker"] -->|lines, beeps| radio["Radio worker"]
  main["Main thread"] -->|settings, test, greeting| radio
  radio -->|text to speak| tts["TTS engine on main"]
  tts -->|WAV| radio
  radio -->|PCM| direct["Direct audio socket"]
  radio -->|PCM fallback| relay["Relay on main"]
  radio -->|delivery status| live
```

- The live worker sends lines and beeps over a `MessagePort` straight to the radio worker. Going through main would break AC-5 whenever main is busy.
- The TTS engine stays on main because it owns the Pocket TTS process, installation and voice chat's share of it. Audio it synthesizes ahead of time (spotter and hazard lines) is copied to the radio worker when ready, so those lines never wait for main. Other lines wait for synthesis, as today.
- The queue is plain state with an injected clock. It holds no audio.

## Tasks

1. **Contract types.** Add message types, guards and constants to `live-engineer-core`. Unblocks the clients plan. (AC-1)
2. **Line queue.** Move the rules from `packages/live-engineer/ui/store.ts` and `live-tts-session.ts` to the server unchanged, and move their test cases with them. (AC-3, EC-1, EC-5 to EC-8)
3. **Radio effect.** Port silence trim, static, high-pass, low-pass, compressor, makeup gain and drive from `live-tts-player.ts`. Browsers implement the compressor themselves, so an exact match is not expected; tune it against recordings of the current output. Resample speech to 48 kHz. (AC-1, AC-12)
4. **Mixer and pacing.** Mix one voice and any number of beeps, with ramps, saturation and elapsed-time pacing. Render in chunks so a long line cannot delay a beep. (AC-4, AC-5, EC-9, EC-14)
5. **Radio worker and sockets.** Add the direct socket, main-thread entry point and relay, access checks, client selection and backpressure. Follow the live worker's socket and restart handling. Register the worker in every build list. (AC-6, AC-7, AC-13, AC-14, EC-3, EC-4, EC-10, EC-11)
6. **Connect producers.** Route live lines, replay lines, beeps, test line, greeting and beep preview to the worker. Send settings changes to it. Return statuses to `LiveEngineerVoiceEngine.handle`. (AC-1, AC-3, EC-6)
7. **State broadcast.** Publish `live-engineer-radio-state` on `/ws`. (AC-11)
8. **Developer tools.** Add a dev-only route that returns a line rendered through the radio effect as WAV, so dev panels use the same effect as production. (AC-1, AC-12)
9. **Cutover.** Together with the clients plan, delete the `/ws` messages listed in the contract, `sendToRadioSink` and the `radioSink` socket field. Update `docs/architecture/live-voice-engine.md`.

Tasks 2, 3 and 4 are independent after task 1. Task 5 needs task 4; task 6 needs tasks 2 to 5. Keep the old path until task 9, but never let both make sound: old messages stop when the new client path is enabled.

## Risks

| Risk | Response |
|---|---|
| Ported effect sounds different | E12 before cutover |
| Windows timers wake late | Elapsed-time pacing with a 40 ms lead; confirm with E3 and E4 on Windows |
| Firewall blocks the extra port | Relay fallback, EC-11 |
| Extra worker costs memory | Measure it together with the removed webview; report both |

## Verification

Focused tests: queue rules, mixer output and pacing with a fake clock. Then `bun run typecheck`, `bun run lint`, and E1 to E7 and E12 from the contract. Run E3 and E4 on Windows as well, and E1 against the compiled binary. Record each outcome. The work is complete only when the clients plan's scenarios also pass against this backend.
