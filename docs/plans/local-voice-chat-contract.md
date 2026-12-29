# Local voice chat contract

Status: approved. Implementation plans: [UI](local-voice-chat-ui-plan.md), [backend](local-voice-chat-backend-plan.md). ADR: [speech engine and spoken text](../adr/0025-small-pocket-tts-with-spoken-text.md).

## Outcome

Any existing AI chat can be used hands-free: the driver talks, sees live transcription, and hears the reply while it is still being generated. Speech recognition and speech synthesis run on the user's machine at no cost. The whole loop is local when the chat provider is also local (LM Studio, Ollama or another OpenAI-compatible server); a cloud chat provider still receives the transcript text, never audio.

## Decisions

| Area | Decision | Reason |
|---|---|---|
| Speech to text, English | Parakeet TDT 110M int8 through `sherpa-onnx-node`, in a backend worker; runtime downloads with the model | 136 MB model unpacked, fastest and most accurate small model in the spike below |
| Speech to text, other languages | Parakeet TDT 0.6B v3 int8, optional download, same code path and runtime | 672 MB model unpacked; covers de, es, fr, it, nl and pt, matching every Pocket TTS language |
| Live partial text | Decode the growing utterance again about every 500 ms | Both models work on complete audio rather than streams; decoding is fast enough to repeat |
| End of speech | Silero voice activity detection in the same worker | Supported by the same runtime |
| Text to speech | The Pocket TTS 3.3.0 sidecar RaceIQ already installs and manages | Already supported on Windows, macOS and Linux; its `/tts` streams audio and stops generating on disconnect |
| Spoken text | The server rewrites telemetry notation as words in the callout language before synthesis; the on-screen text is unchanged | Pocket TTS garbles notation such as `+0.202 s` and `1097m` |
| Chat | Existing chat routes, threads and tools | A voice turn is a normal chat message, so history and tools keep working |
| Turn taking | Automatic end of speech, with interruption; push-to-talk as an alternative | Hands-free by default; push-to-talk covers noisy rooms and speakers |

### Spike results

Ryzen 9 7950X, two inference threads. Word error rate (WER) on 73 LibriSpeech clips (real speech) and 28 motorsport questions spoken by Pocket TTS, clean and with noise at 10 dB signal-to-noise ratio.

| Model | LibriSpeech WER | Motorsport WER | With noise | Final text, 3.2 s clip, p50 | Process memory |
|---|---:|---:|---:|---:|---:|
| Parakeet 110M | 4.1% | 8.1% | 7.7% | 65 ms | 570 MB |
| Parakeet 110M, key terms at boost 3 | 4.7% | 3.9% | 5.5% | 72 ms | 544 MB |
| Parakeet 0.6B v3 | 3.2% | 8.4% | 8.4% | 166 ms | 1,243 MB |
| Parakeet Unified streaming, 560 ms | 2.9% | 7.1% | 6.5% | 1,660 ms | 1,011 MB |
| Moonshine Small Streaming, WASM | 9.6% | 5.2% | 7.7% | 352 ms | 1,279 MB |

Pocket TTS produced its first audio in about 52 ms at p50.

Limits: motorsport speech is synthetic; key terms were chosen with the test sentences in view, so that gain is optimistic; Moonshine ran in Node and its latency includes audio a live session would already have processed; only English was tested; no low-end PC was tested. Parakeet Unified ran slower than real time and is rejected.

Mastra has no local speech recommendation: its documented speech-to-text providers are hosted. Its `CompositeVoice` can wrap a custom provider, but would add a layer without solving turn taking, so chat keeps Mastra agents and speech stays outside them.

## Languages

Voice chat uses the resolved Race Engineer callout language. English uses the 110M model. `de`, `es`, `fr`, `it`, `nl` and `pt` need the optional 0.6B v3 download. A missing model is shown as missing; it never falls back to English silently.

## HTTP

### `POST /api/live-engineer/tts/stream`

Request: `{ "text": string }`, 1 to 500 characters, required. Same access control as `POST /api/live-engineer/tts`.

| Status | Body |
|---|---|
| 200 | `audio/wav`, chunked, `cache-control: no-store`. The header arrives first, then PCM as generated. Read the sample rate from the header; ignore its length fields |
| 400 | Validation error |
| 409 | `{ "error": "preempted" }`: a radio callout holds the engine. Retry the same sentence once the callout ends |
| 503 | `{ "error": "unavailable", "reason": "executable-missing" \| "start-failed" \| "crashed" }` |

- Closing the request cancels synthesis.
- A callout that arrives mid-stream terminates the response with an error; a clean end always means the sentence is complete.
- At most one chat stream is active. The client requests sentences in order.
- Streamed speech plays at the voice's natural tempo. The 1.15x stretch used for callouts needs the complete file.

### Chat requests

The lap, comparison, experiment and race-plan chat `POST` bodies accept optional `voice: boolean`, default `false`. When true, the agent is told to answer in short spoken sentences without tables, lists, code or Markdown. It does not change tools, permissions or stored history.

### Speech models

`GET /api/voice-chat/models` returns `{ "language": string, "model": "parakeet-110m" | "parakeet-0.6b-v3", "state": "missing" | "installing" | "installed" | "unsupported", "downloadBytes": number, "error"?: string }` for the current language. `POST /api/voice-chat/models/install` starts or retries the download and returns the same shape. Downloads are pinned and checksum-verified.

The `sherpa-onnx` runtime is not shipped with the app: install downloads it with the model into the data directory. `installed` means both the pinned runtime and the model are present. `unsupported` means no runtime exists for the platform. `downloadBytes` is the number of bytes still to download for the current language, `0` when installed.

### `WS /api/voice-chat/listen`

Same access control as the existing WebSocket. One session at a time.

| Direction | Message | Meaning |
|---|---|---|
| Client | `{ "type": "start", "mode": "auto" \| "push-to-talk", "keyTerms": string[] }` | First message, required; `keyTerms` may be empty, at most 200 |
| Client | Binary | Mono 16 kHz signed 16-bit little-endian PCM |
| Client | `{ "type": "end" }` | Finish the utterance; required in push-to-talk |
| Server | `{ "type": "ready" }` | Model loaded; send audio only after this |
| Server | `{ "type": "speech-start", "utterance": number }` | Speech detected |
| Server | `{ "type": "partial", "utterance": number, "text": string }` | Replaces the previous partial |
| Server | `{ "type": "final", "utterance": number, "text": string }` | Sent once per utterance; may be empty |
| Server | `{ "type": "error", "code": "model-missing" \| "busy" \| "engine-failed" }` | Sent before close |

An utterance is finalized at 60 seconds. Audio is held in memory only and discarded after the final text.

## Acceptance criteria

| ID | Criterion |
|---|---|
| VC-1 | Speaking shows partial text, then sends one normal chat message when speech ends |
| VC-2 | Reply audio starts before the full text reply has finished |
| VC-3 | Excluding model thinking time, end of speech to first audio is at most 1.0 s at p50 on the reference Windows PC, including end-of-speech silence |
| VC-4 | Talking over the reply stops audio within 300 ms and starts a new turn |
| VC-5 | With models installed, a local chat provider and no internet, a complete voice turn works |
| VC-6 | Microphone audio goes only from the browser to the user's RaceIQ server; it is never stored or sent on |
| VC-7 | Radio callouts take priority over chat speech and are not delayed by it |
| VC-8 | Missing speech model, insecure page, denied microphone and missing engine each show a specific message; typed chat keeps working |
| VC-9 | Closing voice mode, switching chats or leaving the page releases the microphone and stops audio |
| VC-11 | Speech recognition does not delay live telemetry |
| VC-12 | A finished reply can be played again, and stopped, from its footer with voice mode on or off |
| VC-10 | Text chat behaves as before when voice is off, including embeds and external images |

## Edge cases

| ID | Case | Handling | Criteria |
|---|---|---|---|
| EC-1 | The microphone hears the reply through speakers | Browser echo cancellation; interruption needs sustained loud speech or recognised words that are not the reply itself; push-to-talk available | VC-4 |
| EC-2 | Noise or empty transcript | Send nothing; return to listening | VC-1 |
| EC-3 | Reply contains Markdown, code or tables | Speak readable prose only; show the full text | VC-2 |
| EC-4 | Sentence longer than 500 characters | Split at a clause, then at a word | VC-2 |
| EC-5 | Interrupted while the model is thinking | Same cancellation as the chat Stop button, then send the new turn | VC-4 |
| EC-6 | Callout during a reply | Pause chat, play the callout, repeat the interrupted sentence once | VC-7 |
| EC-7 | Speech engine fails mid-reply | Keep the text, show the reason, continue listening | VC-8 |
| EC-8 | RaceIQ opened from another device over plain HTTP | Browsers block the microphone; explain and keep typed chat | VC-8 |
| EC-9 | Speech runtime or model download interrupted | Show retry; do not enter listening | VC-8 |
| EC-10 | Microphone unplugged or sleep | End voice mode with a message | VC-8, VC-9 |
| EC-13 | App update pins a newer speech runtime | The old runtime counts as missing; offer install again; typed chat keeps working | VC-8 |
| EC-12 | Speech decoding while a race is live | Decode in a worker with two threads so telemetry is never blocked | VC-11 |
| EC-14 | New run, removed message or voice mode starting during a replay | Stop the replay | VC-12 |
| EC-15 | Replay without the speech engine | Show the engine message above the message box until dismissed | VC-12 |
| EC-11 | Agent runs a tool or asks for approval | Same on-screen flow as text; speech never counts as approval | VC-10 |

## End-to-end scenarios

Owner: UI plan. Extend `apps/e2e` with Chromium's fake microphone fed from a WAV file, real Parakeet, real Pocket TTS and a deterministic local OpenAI-compatible chat server.

| ID | Setup and action | Expected | Covers |
|---|---|---|---|
| E2E-1 | Play a recorded question | Partial text, one message, audio before the reply completes | VC-1, VC-2, VC-3 |
| E2E-2 | Speak during a long reply, then during thinking | Audio or run stops; second turn sent | VC-4, EC-1, EC-5 |
| E2E-3 | Block all non-loopback traffic after install | Full turn passes; no non-loopback request is attempted | VC-5, VC-6 |
| E2E-4 | Replay a callout during a reply | Callout plays first; sentence then repeats once | VC-7, EC-6 |
| E2E-5 | Deny microphone; use French without its model; use an insecure origin; remove engine; kill engine mid-reply; fail the download; pin a newer runtime than the installed one | Specific message each time; typed chat works | VC-8, EC-7, EC-8, EC-9, EC-13 |
| E2E-6 | Close voice mode, change route, end the microphone track | Track stopped, audio silent | VC-9, EC-10 |
| E2E-7 | Silence, then a reply with a table, code and a 700-character sentence | Nothing sent for silence; only prose requested, each request at most 500 characters | EC-2, EC-3, EC-4 |
| E2E-9 | Voice turns during a telemetry replay | Packet handling and broadcast rate match a replay without voice | VC-11, EC-12 |
| E2E-10 | Voice off: play a finished reply, stop it, play it to the end | Audio stops at once, then every sentence is spoken; no microphone or chat request | VC-12 |
| E2E-8 | Voice off: text chat, tool approval, pages with embeds | Unchanged | VC-10, EC-11 |

E2E-1 stays as the hand-run journey `apps/e2e/voice-chat/spoken-question.spec.ts`. Unit and integration tests cover the others; the [voice chat checklist](browser-smoke-only/VoiceChat.md) names them.

Echo through real speakers (EC-1) and the packaged Windows and macOS webviews also need a manual hardware check. Automated results do not prove them.

## Order

1. Backend prerequisites: prove the packaged Windows and macOS builds can load the downloaded speech runtime, and check latency on a low-end PC with real recorded driver speech. The runtime is downloaded, so nothing ships beside the binary. The spike showed a compiled Bun binary cannot find the native module on its own, so the packaged app must load it from the data directory.
2. UI and backend in parallel; the UI can use contract-conforming socket and WAV stream fixtures.
3. Integration: run every scenario above and record results.
