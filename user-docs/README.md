# RaceIQ User Documentation

Guides for installing, configuring, and using RaceIQ. Developer documentation lives in [docs](../docs/README.md).

## Installation

- [Windows](installation/windows.md) — install the desktop application and configure native or UDP telemetry.
- [Docker on Linux](installation/docker.md) — run the published non-root container with persistent storage.
- [Dashboard access and security](installation/network-access.md) — choose password protection, share dashboard/HUD links, manage the opt-in browser-origin whitelist and environment overrides, authenticate API clients, recover forgotten passwords, and disable password protection from the terminal.

## Guides

- [Spectate View](guides/spectate-view.md) — replay compared laps with synchronized cars, driver inputs, circuit findings, and time-window telemetry.
- [OpenAI-compatible AI setup](guides/openai-compatible-ai.md) — connect RaceIQ to LM Studio, Ollama, OpenRouter, LiteLLM, or another compatible provider.
- [DeepSeek AI setup](guides/deepseek-ai.md) — use DeepSeek for lap analysis, chat, auto-tune, and driver profiles.

## Operations

- [Session storage](operations/session-storage.md) — compression, cleanup, and orphan handling.
- [Diagnostic export](operations/diagnostic-export.md) — archive contents, retention, error coverage, hardware limitations, privacy, and verification.
