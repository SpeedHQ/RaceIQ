# Ask the Race Engineer: UI plan

Status: approved, in progress.

Contract: [race-engineer-questions-contract.md](race-engineer-questions-contract.md) · Backend: [race-engineer-questions-backend-plan.md](race-engineer-questions-backend-plan.md) · ADR: [0028](../adr/0028-race-engineer-answers-from-live-tools.md)

## Scope

The client is deliberately thin. It captures the microphone, plays the radio stream, shows the state Bun sends, and edits settings. It does not order, time, pause, retry or interpret answers.

Depends only on backend step B1.

## Work

### U1. Shared voice parts

- Move AI Chat's capture, resampler, waveform, mode switch, talk button and speech-model prompt into a shared UI module. Do not copy them.
- `VoiceSession` and `SpeechQueue` stay in AI Chat; the Race Engineer does not use them.
- Add one microphone owner across features. Starting one stops the other.
- AI Chat pauses while the radio speaks. Otherwise its behaviour does not change.

### U2. Radio playback

- None of its own. Answers arrive in the radio stream that `RadioAudio` and the desktop app already play.

### U3. Ask controls

- In `RadioModal`: start and stop voice, the **Hands-free** / **Push to talk** switch saved to `aiChatVoiceMode`, a text field, and the question, answer and phase from Bun.
- Voice keeps running when the modal closes, and stops when the driver leaves the live dashboard. The dock shows whether it is listening.
- Announce phases to screen readers.

### U4. In-game key for push to talk

- Extend the desktop global-key code to report press and release through the overlay host channel to Bun, which applies them to the listening session.
- Report when another app already holds the key.
- Outside the Windows desktop app, the key works only while RaceIQ has focus. Say so in settings.
- The live dashboard must be open, because it owns the microphone.

### U5. Settings

In **Settings** → **Race Engineer**:

- Provider and model, showing **Use AI Chat settings** when empty.
- Recommend fast models with the reason: "Fast models answer sooner while you drive." Extend `recommended-model`; do not add a second list.
- Show the slow-model warning when Bun reports it.
- Voice mode, using the same setting as AI Chat, and the talk key. Suggest push to talk for noisy rooms.
- Note that a cloud provider receives the question and session data, including rival names, but never audio.

### U6. Text and docs

- Add English messages, then translate every supported locale through the translation subagent.
- Acknowledgements and failure lines are spoken by Bun, so they live with the callout texts in each callout language.
- Add `user-docs/guides/ask-the-race-engineer.md`, link it from the index, and add one line under Features in `UNRELEASED.md`.
- No new route, so no new screenshot case is needed. Update existing captures if the radio or settings pages change.

### U7. Wake word

- Third voice option, **Wake word**, saved as `raceEngineerWakeWord` on top of hands-free. AI Chat keeps showing hands-free.
- The status and settings show the phrase for the callout language.

## Order

U1 first. Then U2, U3 and U4 in parallel. U5 needs B1 only. U6 last.

## Risks

| Risk | Handling |
|---|---|
| Moving the voice parts breaks AI Chat | Its existing voice tests must pass before U3 starts |
| Browser blocks audio or microphone | Report `failed`; reuse existing permission messages; typed questions still work |
| The dashboard is in the background while driving | Manual Windows check with the game focused |

## Verification

| Work | Proof |
|---|---|
| U1 | Existing AI Chat voice tests and suite pass |
| U2 | S1, S2, S3: AC1, AC2, AC4, E29 |
| U3 | S4, S6, S9, S11: AC5, AC7, AC8, AC12, AC14, E12, E15–E18, E30 |
| U4 | S11, plus a manual Windows check of hold, release and key conflict |
| U5 | S10: AC13 |
| U6 | `bun run i18n:check-keys` |
| U7 | S18: AC21 |
| All | Visual check at desktop and mobile widths; keyboard-only use; `bun run typecheck`; `bun run lint` |

The remaining data criteria, AC3, AC6, AC9–AC11 and AC15–AC20 and AC22, are checked through this UI in S1, S5, S7, S8 and S12–S17.

## Done when

Every UI-mapped criterion passes against the real backend, and any check that could not run is listed.
