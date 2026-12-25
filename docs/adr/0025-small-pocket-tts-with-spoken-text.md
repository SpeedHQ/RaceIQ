---
status: accepted
---
# AI chat keeps the small Pocket TTS model and spells telemetry as words

Spoken AI chat replies sounded unnatural. Pocket TTS garbled telemetry notation such as `+0.202 s`, `1097m` and `T4 (-0.199 s)`, and the replies themselves were written like reports. We considered phoneme input, emotion control and a different speech engine.

Decision: keep the small Pocket TTS 3.3.0 models RaceIQ already runs, for chat and race callouts, in all seven callout languages. Before chat text reaches the engine, `spokenText` rewrites times, units, signs, ranges and turn labels as words in the callout language. The text shown in chat is unchanged. Chat prompts ask for plain engineer wording, and voice turns ask for short replies with few, rounded numbers.

Rationale: the garbling came from the notation, not the voice, and the same content written as words was spoken correctly. In a side-by-side comparison using the same voices, the project owner clearly preferred the small model to the 24-layer one. Keeping it needs no new engine, download, GPU or rebuilt voice packs. Emotion control was dropped as a requirement.

Alternatives not chosen:

- **Pocket TTS 24-layer models:** fast enough on CPU, but sounded worse to the project owner, need larger downloads and cannot load existing voice packs.
- **Community phoneme model for Pocket TTS:** accepts IPA in all seven languages, but made more word errors and dropped a sentence in testing. The stock models already said the track names we tried recognisably.
- **Pocket TTS emotion variants:** SouraTTS is English only. Switching between voices cloned per mood works with the current engine, but needs a good recording for each mood.
- **Kokoro:** fast on CPU and accepts phonemes, but has no German or Dutch voices and no emotion control. Rejected by the project owner.
- **Qwen3-TTS, Chatterbox and CosyVoice 3:** offer emotion control, but ran slower than real time on CPU or, for CosyVoice 3, too slowly on a nearly full 12 GB GPU. A GPU voice would also compete with the game.

Consequences:

- Chat voice has no direct phoneme or emotion control.
- New notation in replies must be added to `spokenText` for every callout language.
- Revisit this if a model adds emotion or phoneme control in all seven languages at a similar CPU cost.

Plan: [Backend plan](../plans/local-voice-chat-backend-plan.md), [contract](../plans/local-voice-chat-contract.md)
