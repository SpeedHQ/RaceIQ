# RaceIQ Documentation

Documentation is organized by audience. Users start with the [user documentation](../user-docs/README.md) (installation, guides, troubleshooting); use contributor, operations and architecture pages when changing or self-hosting RaceIQ.

## Contributors

- [Contributing](../CONTRIBUTING.md) — repository entry point and contribution workflow.
- [Development](contributing/development.md) — install, run, seed data, and manage schema changes.
- [Working with Effect](contributing/effect.md) — required Effect Solutions guidance, pinned v4 API checks, lifecycle and durable retry conventions, and verification.
- [AI provider testing](contributing/ai-provider-testing.md) — DeepSeek provider internals, AI quality evaluations, and the LM Studio smoke test.
- [macOS desktop build](../apps/desktop/README.md) — build the local Tauri app and verify its Bun backend lifecycle.
- [Frontend development](contributing/frontend.md) — component ownership, live-state boundaries, and routing contracts.
- [Background operation flow](contributing/background-operation-flow.md) — reuse sparse recording conversion's confirmation dialog, non-modal bottom-right progress, result/retry, and inline maintenance pattern.
- [Performance benchmarks](contributing/performance-benchmarks.md) — run parser, replay, and process-isolated performance measurements.
- [Track curation](contributing/track-curation.md) — curate and verify track metadata and geometry.
- [Telemetry recordings](contributing/telemetry-recordings.md) — capture, import, and preserve development telemetry.
- [AMS2 dump recording](development/ams2-dump-recording.md) — record raw AMS2 session transitions for fixture testing.
- [Adding new game support](contributing/adding-new-game-support.md) — implementation locations, human capture steps, sparse recording, fixture preparation, and correctness verification.
- [Tests](contributing/tests.md) — how to write a test, where it goes, and the unit, integration and smoke rules.
- [Test troubleshooting](contributing/test-troubleshooting.md) — diagnose test processes that do not exit.
- [End-to-end testing](contributing/e2e-testing.md) — audit route surfaces, seeded five-game coverage, telemetry semantics, and visual evidence.
- [Setup range data](contributing/setup-range-data.md) — maintain game setup limits and provenance.

## Architecture

- [Overview](architecture/overview.md) — service boundaries, five game adapters, ports, and telemetry flow.
- [Feature packages](architecture/feature-packages.md) — agreed target pattern: one feature workspace with `ui/`, `server/`, `contracts/` and colocated E2Es; import boundaries, host composition and Turbo selection.
- [Race results](architecture/race-results.md) — persisted results, pit events, provenance, and reconciliation.
- [AI system](architecture/ai-system.md) — agents, experiment focus, Mastra setup, and evaluators.
- [Setup Engineer](architecture/setup-engineer.md) — tuning experiment and agent boundaries.
- [Telemetry recording](architecture/telemetry-recording.md) — raw capture, replay, and reprocessing formats.
- [Lap telemetry cache](architecture/lap-cache.md) — in-memory cache policy and invalidation.
- [Driver corner analytics](architecture/driver-corner-analytics.md) — Parquet store, build and query rules for turn repeatability.
- [Lap detection](architecture/lap-detection.md) — per-game detector behavior and lifecycle.
- [Spectate View behaviour](architecture/spectate-view.md) — alignment, estimates, focus modes, installed scenery, and rendering rules.

## Operations

- [Dashboard access and security reference](operations/dashboard-access.md) — authentication storage, API clients, first-run ownership, origin whitelist, and environment overrides.
- [Diagnostic export](operations/diagnostic-export.md) — archive contents, log retention, hardware probes, privacy boundary, and source map.
- [Session storage maintenance](operations/session-storage.md) — compression, empty-session deletion, and orphan cleanup.
- [Docker image publishing](operations/docker-images.md) — rolling back `latest` and publishing branch images.

## Reference

- [Motion and attitude coverage](reference/motion-attitude.md) — pitch, roll, yaw, suspension and chassis-load channels by game, and Lap Replay attitude sign conventions.
- [Game feature coverage](reference/game-feature-coverage.md) — product-surface and high-level source gaps across supported games.
- [Race Engineer capability matrix](reference/race-engineer-coverage.html) — which Race Engineer callout families run in each game and which semantics block the rest.
- [Static lap analysis catalog](reference/static-lap-analysis-catalog.md) — detector IDs, thresholds, capability guards, persistence, and version workflow.
- [Telemetry reference](reference/telemetry.md) — field availability, provenance, and limitations by game.
- [ACC adapter](reference/adapters/acc.md) — ACC shared-memory behavior.
- [iRacing adapter](reference/adapters/iracing.md) — iRacing SDK and import behavior.
- [Generated telemetry catalog](../packages/shared/telemetry/catalog/generated/TELEMETRY_CATALOG.md) — exhaustive generated fields and semantics.
- [Generated telemetry compatibility matrix](../packages/shared/telemetry/catalog/generated/telemetry-catalog-matrix.md) — cross-game semantic coverage.
- [Community tunes](integrations/community-tunes.md) — CDN publishing and synchronization contract.
- External source specifications:
  - [ACC shared-memory specification](reference/external/acc/acc-shared-memory-v1.8.12.pdf)
  - [AC Evo shared-memory specification](reference/external/ac-evo/ac-evo-shared-memory-v1.pdf)
  - [F1 25 UDP specification](reference/external/f1-25/f1-25-udp-specification-v3.pdf)

## Research

- [Telemetry fidelity](research/telemetry-fidelity.md) — fixture-backed capture-frequency and duplicate-frame findings.

## Active work

Only unresolved work belongs here.

- [Project status index](project-status/README.md)
- [Setup Engineer](project-status/setup-engineer.md)
- [Per-car setup ranges](project-status/per-car-setup-ranges.md)
