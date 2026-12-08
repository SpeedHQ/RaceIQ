# Race Results

RaceIQ normalizes race outcomes and pit activity into game-neutral records that can be rebuilt from stored telemetry and consumed consistently across product surfaces.

## Data contract

`session_results` stores at most one normalized result per telemetry session. It records session type, classification, finishing and qualifying positions, podium and fastest-lap flags, pit count, strategy snapshots, derivation status, provenance, and unresolved reasons.

`pit_events` stores an ordered ledger for a result. Events may include lap, elapsed time, duration, service classification, tyre details, and fuel changes. Missing values remain nullable. A pit event does not imply tyres or fuel were changed unless source data supports that conclusion.

## Derivation and provenance

Pure functions under `packages/backend-core/race-results/` normalize adapter-specific source data. Shared rules:

- derive classifications and positions only from explicit evidence;
- distinguish unknown, unsupported, and ambiguous values from zero;
- preserve fuel added separately from fuel level;
- classify pit service only when tyre or fuel evidence exists;
- retain source details and the rule used for derived flags.

Game adapters expose source data without changing the shared result contract.

## Reconciliation

`packages/backend-core/race-results/reconcile.ts` provides the common path for live completion and historical enrichment. It processes sessions in bounded order, decodes available raw telemetry, derives a result, and upserts the result and pit ledger. Stable session and event identities make reconciliation safe to rerun without duplicate rows.

Reconciliation streams capture frames (including segment boundaries and parser context), hashes raw capture bytes, and accumulates only result evidence (pit transitions, lap positions, and classification claims). It does not serialize or hash every decoded packet, populate the whole-capture source cache, or retain every parsed packet. Provenance retains raw capture identity and processing versions; historical decoded fingerprints disappear when their results are reconciled again. Motec archives retain their existing decoded-packet path.

Failures enrich reconciliation status instead of invalidating the underlying session. Results report processed, enriched, unchanged, skipped, ambiguous, and error outcomes with per-session reasons.

## APIs and consumers

Typed routes expose individual results, bounded reconciliation, recent summaries, and aggregates. Aggregate queries scope by game before applying driver, car, or track identity filters. Clients consume shared DTOs rather than reproducing result calculations in page components.

## Primary implementation

- `packages/backend-core/race-results/derive.ts`: normalized derivation
- `packages/backend-core/race-results/source.ts`: adapter source extraction
- `packages/backend-core/race-results/reconcile.ts`: idempotent enrichment
- `packages/backend-core/race-results/aggregates.ts`: game-scoped summaries
- `packages/backend-core/db/schema.ts`: `session_results` and `pit_events`
- `packages/backend-core/db/session-result-queries.ts`: result persistence and reads
