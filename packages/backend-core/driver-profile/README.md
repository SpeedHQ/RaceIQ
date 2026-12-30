# Driver profile

## Purpose

Build deterministic, game-scoped driver fingerprints from stored laps and generate a short AI summary grounded in the overview. This domain owns detector rollups, physics-style axes, normalized trend windows, prompt construction, and profile-run orchestration.

## Structure

- `load.ts` loads the newest usable telemetry and aligns metadata, insights, and style summaries.
- `detectors.ts` aggregates per-lap findings and derives ranked weaknesses and style axes.
- `trend.ts` normalizes pace within game/car/track contexts and compares recent and previous windows.
- `fingerprint.ts` assembles the stable persisted fingerprint contract.
- `overview.ts` builds the Driver page overview: six traits over two 90-day windows, strength and next focus, faults and weekly pace. It is pure; `now`, laps and cached findings are inputs.
- `findings.ts` maps every finding to one trait and counts it for the Driver page: previous period, time loss, stint split and example. It is pure.
- `prompt.ts` renders the 90-day overview (measured traits, faults, pace) for the profiler.
- `runner.ts` handles provider setup, deduplication, stale-result rejection, persistence, and background batching.
- `math.ts` contains shared deterministic numeric helpers.

## Boundaries and invariants

Fingerprints are global to one selected game. Trend input is newest-first; detector results remain paired with lap metadata before deterministic lap-id sorting. Missing measurements stay `null`, detector frequencies are per-lap, and unquantified weaknesses remain separate from time-loss rankings. The prompt omits unmeasured traits. Advice may only cite listed fault ids, each once; otherwise the run fails and the last good summary stays. The fingerprint still gates and is saved with each run. Summaries stored without `advice` read as ungrounded. The pool key carries a prompt version. Runner writes a result only when its lap-pool key is still current and no newer successful run exists.

Database access, telemetry decoding, AI providers, settings, and HTTP routing stay outside this domain's pure calculation modules.

## Overview

`GET /api/drivers/profile/overview` follows `docs/plans/driver-profile-overview-contract.md`; `docs/plans/driver-page-contract.md` adds the weeks, findings and missing samples of each trait. It reads career rollups, lap metadata, race results and current-version cached findings; it never decodes telemetry or calls a model. A lap without cached findings is unanalysed, and a detector that could not run is never counted as clean. It is separate from the fingerprint, so persisted AI runs are unaffected.

## Corner repeatability

Turn spreads over many laps come from a separate rebuildable store. See [Driver corner analytics](../../../docs/architecture/driver-corner-analytics.md).

## Testing

The overview builder and route are covered in `packages/backend-core/test/unit/driver-profile/overview.test.ts` and `overview-route.test.ts`. Pure aggregation and trend contracts are covered in `apps/backend/test/unit/driver-profile/fingerprint.test.ts` and `apps/backend/test/unit/driver-profile/trend-provenance.test.ts`; prompt shape and evidence restrictions are covered in `apps/backend/test/unit/driver-profile/prompt.test.ts`. Runner changes should additionally cover pool-key deduplication, background batching, stale-result rejection, provider failure, and persistence payloads.
