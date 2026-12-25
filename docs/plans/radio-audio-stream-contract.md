# Race Engineer audio stream: contract

Status: approved. Plans: [backend](radio-audio-stream-backend-plan.md), [clients](radio-audio-stream-clients-plan.md). ADR: [stream radio audio from the backend](../adr/0027-stream-radio-audio-from-backend.md).

## Outcome

The backend decides, renders, mixes and paces all radio audio: spotter and Race Engineer lines, radio static, test lines, greetings and proximity beeps. Clients receive PCM and write it to the speaker. The desktop app plays it from Rust, so its hidden `/radio` webview is removed.

Out of scope: hands-free voice chat audio (it needs the page's microphone and echo cancellation), overlay sounds in `apps/client/src/lib/sound.ts`, callout triggers and wording, and an output-device picker.

## Ownership

| Concern | Owner |
|---|---|
| Queue, preemption, expiry, delivery status | Backend |
| Volume, radio static, filters, silence trim, beeps, mixing, pacing | Backend |
| Choosing the one client that plays | Backend |
| Jitter buffer of at most 120 ms, resampling to the device, reconnecting | Client |

Clients never receive line text, priorities or deadlines for playback, and keep no queue.

## Connection

1. The client opens `ws(s)://<backend>/api/live-engineer/audio?client=desktop|browser`.
2. The backend sends `{ "type": "audio-endpoint", "protocolVersion": 1, "port": 53140 }`. `port` is `null` when the direct socket is unavailable.
3. The client tries `ws://<same host>:<port>/audio?client=...`. On success it closes the first socket once the direct one has sent `audio-format`. If that fails within 1 s, `port` is `null`, or the page is served over HTTPS, it stays on the first socket, where the main thread relays the same stream.

Rules:

- Both sockets apply the backend's Host, Origin and cross-site checks. Same-PC callers with a loopback address need no sign-in, which the native client depends on. Every other caller must be signed in. A proxy on the same PC must send `X-Forwarded-*` headers, otherwise its remote callers look local.
- An unknown `client` value is rejected with HTTP 400. Unknown message types are ignored.
- The endpoint always exists. `liveSpotterEngineer` keeps gating lines and proximity beeps where they are produced, so with it off only previews and test lines are heard.
- A browser opens the socket only where it registers as a radio sink today: in the app shell, when the desktop app does not own startup.

## Messages

Server to client:

| Frame | Shape | Meaning |
|---|---|---|
| Text | `{ "type": "audio-endpoint", "protocolVersion": 1, "port": number \| null }` | First message on the main socket only |
| Text | `{ "type": "audio-format", "protocolVersion": 1, "sampleRate": 48000, "channels": 2, "encoding": "s16le", "packetMs": 20 }` | Sent once per socket before any audio. On the main socket it follows `audio-endpoint` at once, even when a port is offered |
| Binary | 3840 bytes: 960 interleaved stereo frames, signed 16-bit little-endian | One 20 ms packet |

Client to server:

| Frame | Shape | Meaning |
|---|---|---|
| Text | `{ "type": "audio-ready", "ready": boolean }` | Whether the client can make sound now. Sent after `audio-format` and on every change. A client counts as not ready until it sends `true` |

There are no played, started or completed messages. A client that receives an unsupported `protocolVersion` closes the socket and logs it.

## Stream behavior

- Packets are sent only while something is audible. Silence between sounds is not sent.
- The backend paces by elapsed time, not by counting timer ticks: on each wake-up it sends every packet that is due. It never sends more than 40 ms ahead of real time.
- A client starts output after 40 ms is buffered or 40 ms has passed since the first packet. When it runs dry it outputs silence and applies the same start rule again. Above 120 ms it discards the oldest audio down to 40 ms.
- When a socket has more than 100 ms of unsent audio, the backend drops new packets for it instead of queueing them.
- Volume and the static setting are applied by the mixer. A volume change is audible within one packet plus the client buffer.
- Starting, stopping and replacing a sound uses a gain ramp of at most 5 ms so it does not click.

## Active client

Exactly one ready client receives audio. A ready `desktop` client wins; otherwise the longest-connected ready `browser` client. When the active client disconnects or becomes not ready, the next packet goes to the next candidate. A gap of up to 50 ms without a ready client does not fail a line, so a client can change sockets.

## Lines and delivery status

Queueing keeps today's rules in `packages/live-engineer/ui/store.ts`: which lines preempt, which are held, which replace older ones, and expiry on `expiresSessionTimeMs`. Family switches are read per game when a line starts and while it plays.

`LiveEngineerDeliveryStatusV3` keeps its shape but is now produced inside the backend:

| Status | When |
|---|---|
| `started` | First packet of the line is sent |
| `completed` | Last packet is sent and 40 ms has passed |
| `preempted` / `superseded` | A higher-priority line replaced it |
| `muted` / `radio-disabled` | Its family is off |
| `failed` / `expired`, `tts-unavailable`, `decode-failed` | Same causes as today |
| `failed` / `audio-blocked` | No ready client when the line would start, or none left while it plays |

The status describes what was streamed, not what the driver heard; the gap is at most the client buffer.

## Test line, greeting and beep preview

- `POST /api/live-engineer/radio-test` with `{ "volume": 0..1 }` keeps its shape and returns `{ "ok": true }`. It now plays through the mixer. A live line keeps priority.
- `POST /api/live-engineer/beep-preview` with `{ "volume": 0..1 }` returns `{ "ok": true }` and plays one centred beep. Out-of-range input returns 400.
- Both play on the active client, which may be another device.
- Beeps mix over speech and never interrupt it. They bypass the voice filters, as today.

## State on `/ws`

`{ "type": "live-engineer-radio-state", "speaking": boolean }` goes to every client on connect and on change. `speaking` covers live lines, chained lines, test lines and greetings, not beeps. Voice chat uses it to yield to callouts.

Removed from `/ws`: `live-engineer-voice-line`, `proximity-beep`, `live-engineer-radio-test`, `live-engineer-radio-greeting`, inbound `live-engineer-delivery-status`, and the `?radio=1` query. Client and server ship together, so no compatibility period is needed.

## Acceptance criteria

- **AC-1** Every sound listed in Outcome is rendered by the backend and reaches the client only as PCM.
- **AC-2** Clients hold no line queue, expiry, priority or delivery logic.
- **AC-3** Preemption, holding, replacement, expiry and mute outcomes match today's rules.
- **AC-4** After a preemption, no more than 120 ms of the old line is still played.
- **AC-5** With pre-synthesized audio and a loopback client, the time from a spotter line or beep event to the client's first output sample is at most 100 ms at p95.
- **AC-6** A 500 ms block of the backend main thread causes no gap in a line already playing on the direct socket.
- **AC-7** Exactly one client plays, and playback moves on when that client leaves.
- **AC-8** The desktop app creates no radio webview, and callouts play whichever page is open and with the main window closed to the tray.
- **AC-9** The desktop client recovers without a restart from a backend restart, output-device change, device removal and sleep.
- **AC-10** Browser-only use works over plain HTTP on the local network.
- **AC-11** Voice chat yields to callouts in every connected window.
- **AC-12** The radio effect sounds equivalent to today's in a side-by-side listening check.
- **AC-13** The audio sockets enforce the access rules above.
- **AC-14** It works in the compiled Windows, macOS and Linux desktop apps.

## Edge cases

| Id | Case | Handling | Criteria |
|---|---|---|---|
| EC-1 | No client is ready | Line fails with `audio-blocked`; it is not kept for later | AC-3, AC-7 |
| EC-2 | Browser blocks autoplay | Client reports `ready: false`, resumes on the next user gesture, then reports `true` | AC-7, AC-10 |
| EC-3 | Client stalls or its network is slow | Backend drops packets past 100 ms; client trims past 120 ms. Audio skips but never lags | AC-4 |
| EC-4 | Active client disconnects during a line | The line continues on the next ready client from the current position; with none left it fails | AC-7 |
| EC-5 | Session reset or replay seek during a line | Stop output, clear the queue and cancel synthesis | AC-3 |
| EC-6 | A family is switched off during its line | Line stops and reports `muted`; an unrelated switch does not disturb it | AC-3 |
| EC-7 | A line expires while it is being synthesized | Reports `expired` and is never sent | AC-3 |
| EC-8 | A line is queued behind the current one | Closing static is skipped and the next line starts without opening static | AC-3, AC-12 |
| EC-9 | Beeps during speech | Mixed with saturation, no wrap-around | AC-1 |
| EC-10 | Radio worker crashes | Restarted; the current line fails; clients reconnect through the main socket | AC-9 |
| EC-11 | Direct port is unreachable | Client stays on the relay. A blocked main thread can then cause gaps | AC-10 |
| EC-12 | No output device, or the device disappears | Native client reports `ready: false`, keeps looking, then reports `true` | AC-9 |
| EC-13 | Device runs at 44.1 kHz, is mono, or has more than two channels | Client resamples and maps channels. Mono averages both; extra channels are silent | AC-9 |
| EC-14 | PC sleeps and wakes | Pacing restarts from now; missed packets are not sent in a burst | AC-4, AC-9 |

## End-to-end scenarios

Owner: backend plan for E1-E7 and E12, clients plan for E8-E11. All use the real server, radio worker and sockets, with the existing fake Pocket TTS process (`packages/live-engineer/test/server/fake-pocket-tts.ts`) for repeatable speech. The client under test writes received audio to memory or a WAV file.

| Id | Scenario | Expected | Covers |
|---|---|---|---|
| E1 | Replay a recording that produces pace, engineer and spotter lines, and beeps, to a recording client | Lines in the expected order, correct statuses, beeps panned to the right side | AC-1, AC-3, EC-9 |
| E2 | Send a spotter line during a pace line; repeat with hazard and held lines, and an expiry during slow synthesis | Old audio ends within 120 ms; held lines chain without static between them; the expired line is never sent | AC-3, AC-4, EC-7, EC-8 |
| E3 | Trigger 100 cached spotter lines and 100 beeps | p95 at most 100 ms | AC-5 |
| E4 | Block the main thread for 500 ms during a line on the direct socket | No missing or late packets | AC-6 |
| E5 | Connect two browsers and a desktop client, toggle readiness, disconnect each in turn, then all | One recipient at a time in the defined order; last case fails with `audio-blocked` | AC-7, EC-1, EC-4 |
| E6 | Pause reading on a client for 2 s; suspend the pacing clock; kill the radio worker | No backlog or burst afterwards; service resumes | EC-3, EC-10, EC-14 |
| E7 | Connect cross-origin, from a non-loopback address without sign-in, and with an unknown `client` value | Rejected | AC-13 |
| E8 | Playwright on `/live` over plain HTTP: play a line, change volume, toggle an unrelated family then its own, reset the session, block the direct port | Line survives the unrelated change, stops on its own; the relay works | AC-2, AC-10, EC-2, EC-5, EC-6, EC-11 |
| E9 | Two pages connected, voice chat active in the one that is not playing | Voice chat yields while `speaking` is true | AC-11 |
| E10 | Rust client against the real server with a recording output: play, restart the backend, remove and restore the output, 44.1 kHz and mono outputs | Correct audio, reconnects, readiness reported | AC-9, EC-12, EC-13 |
| E11 | Packaged desktop app on each OS: change page, close to tray, switch output device, sleep and wake | Audio continues; no `radio` window exists | AC-8, AC-9, AC-14 |
| E12 | Render the same speech with the current browser chain and the new one | Listener finds them equivalent; levels within 1 dB RMS | AC-12 |

E11 and the listening part of E12 need a person and real hardware. They stay unverified until someone does them.
