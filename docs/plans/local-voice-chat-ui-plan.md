# Local voice chat UI plan

Status: approved. Contract: [local voice chat](local-voice-chat-contract.md). Companion: [backend plan](local-voice-chat-backend-plan.md).

## Scope

Microphone capture, live transcript, turn taking, sentence playback and voice controls in the shared chat panel. No new chat page, thread type or 3D avatar.

## Owned areas

- `packages/assistant-ui/ui/ai-chat/`: voice session, controls and `ChatPanelThread` integration
- `packages/live-engineer/ui/audio/`: streaming playback beside `LiveTtsAudioPlayer`
- `apps/client/messages/`: copy in every locale
- `apps/e2e/`: scenarios from the contract

## Tasks

1. **Microphone access.** Test capture and echo cancellation in Chrome, WebView2 and WKWebView. (VC-8, EC-1)
2. **Speech input.** Capture with an `AudioWorklet`, convert to the contract's PCM format and use the listen socket. Show the server's download size (runtime and model) and install state before first use. Send track, corner and car names as key terms. Release the microphone on every exit. (VC-1, VC-5, VC-6, VC-9, EC-2, EC-9, EC-10, EC-13)
3. **Turn state.** One explicit state machine: `off -> loading -> listening -> thinking -> speaking -> listening`, plus `error`. Automatic and push-to-talk modes. (VC-1, VC-4, EC-1, EC-5)
4. **Sentence queue.** Read assistant text as it streams, remove Markdown, code and tables, and split into sentences of at most 500 characters. Exclude reasoning and tool output. (VC-2, EC-3, EC-4)
5. **Streaming playback.** Parse the WAV header, schedule PCM chunks without gaps, fetch one sentence ahead only after the current response completes, and abort on interruption. Clean voice, without the radio filter. (VC-2, VC-4, EC-7)
6. **Callout priority.** Pause chat while the radio plays; repeat an interrupted sentence once. (VC-7, EC-6)
7. **Controls.** Microphone button in the composer; compact bar with state, partial text, mute, stop and mode. Keyboard accessible, state announced, reduced motion respected. Say when the selected chat provider is not local. (VC-8)
8. **Translations.** English strings first, then every supported locale.

## Verification

Focused tests only for sentence splitting and turn transitions. Then `bun run typecheck`, client lint and E2E-1 to E2E-9, plus the manual hardware check. Mocked audio is not completion evidence.

## Acceptance

VC-1 to VC-11 pass through the real app with the real backend.
