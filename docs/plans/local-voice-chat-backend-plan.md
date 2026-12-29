# Local voice chat backend plan

Status: approved. Contract: [local voice chat](local-voice-chat-contract.md). Companion: [UI plan](local-voice-chat-ui-plan.md). ADR: [speech engine and spoken text](../adr/0025-small-pocket-tts-with-spoken-text.md).

## Scope

Local speech recognition, streaming synthesis from the existing Pocket TTS process, callout priority and spoken-style replies. No second TTS process, database change or stored audio.

## Owned areas

- `packages/live-engineer/server/tts-engine.ts`, `tts-routes.ts`
- Chat routes: `apps/backend/src/routes/laps/chat-routes.ts`, `laps/comparison-routes.ts`, `tune-chat-routes.ts`, `race-plan-chat-routes.ts`
- `packages/assistant/`: one shared spoken-style instruction
- New speech recognition module, worker, runtime and model installer, and routes; reuse the Pocket TTS installer's download and checksum helpers
- Loading the downloaded `sherpa-onnx` runtime in packaged builds; release packaging ships none of it

## Tasks

1. **Stream synthesis.** Pocket TTS already streams; `synthesize()` currently buffers the full response with `arrayBuffer()`. Add `synthesizeStream(text, signal)` that forwards chunks and shares startup, voice and failure handling. Leave the cached callout path unchanged. Use a time limit for the first chunk and for stalls, not for total duration. (VC-2, VC-3, EC-7)
2. **Priority.** A callout aborts the active chat stream before synthesizing. New chat streams get `409` until it finishes. Prewarming yields to both. (VC-7, EC-6)
3. **Route.** Add `POST /api/live-engineer/tts/stream` as defined in the contract; pass client disconnect through to Pocket TTS. (VC-2, VC-4, VC-8)
4. **Voice replies.** Accept `voice` on the four chat bodies and append the shared instruction. (VC-2, VC-10, EC-3)
5. **Packaging proof, first.** Load the downloaded `sherpa-onnx-node` runtime from the data directory in the packaged Windows and macOS builds. If the native module cannot load reliably, run the upstream recognizer as a managed process like Pocket TTS; the contract does not change. (VC-5)
6. **Recognition worker.** Run voice detection and Parakeet off the main thread with two inference threads. Load on first use and unload after five idle minutes. Skip a partial decode while another is running; never skip the final. (VC-1, VC-3, VC-11, EC-2, EC-12)
7. **Key terms.** Use beam search with the supplied terms. Tune the boost on real driver recordings, since boost 3 raised general WER from 4.1% to 4.7%. (VC-1)
8. **Socket and models.** Implement the listen socket and model routes. Install downloads the pinned runtime and model together, reports `downloadBytes`, and treats an older pinned runtime as missing. Include the CC-BY-4.0 attribution for both Parakeet models. (VC-5, VC-6, VC-8, EC-9, EC-13)

## Verification

Extend the existing engine and TTS route tests for: first chunk forwarded before the end, disconnect cancels, callout preempts, crash mid-stream, and first-chunk timeout. Then `bun run typecheck` and the backend side of E2E-1 to E2E-5, E2E-8 and E2E-9. Measure callout latency with and without active chat speech for VC-7.

## Acceptance

The contract's HTTP behavior and VC-1 to VC-8, VC-10 and VC-11 pass with the real UI and real Pocket TTS.
