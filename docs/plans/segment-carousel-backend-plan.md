# Segment carousel backend plan

Contract: [segment carousel contract](segment-carousel-contract.md). UI: [UI plan](segment-carousel-ui-plan.md).

## Scope

Owned: `packages/shared/racing/live/types.ts` (new types), `packages/shared/telemetry/live/contracts.ts` (context field), new `packages/backend-core/live-strategy/segment-tracker.ts`, wiring in `packages/backend-core/telemetry/live-pipeline.ts`, the frame projector and `websocket-manager.ts` as needed, new tests under `apps/backend/test/live-strategy/`.
Not owned: client code, track data, curated segments.

## Tasks

- B1 Types + context field per contract.
- B2 `SegmentTracker`: trace per lap, segment state machine, wraparound, reference from best valid lap, rewind handling, reset.
- B3 Wire into pipeline next to `sectorTracker.feed`; reset on the same identity changes; publish `context.segments`.
- B4 Tests: tracker unit for boundaries, wrap, rewind, reference replacement, invalid lap; replay test proving IA1/IA2.

## Acceptance

B-AC1 contract types compile; B-AC2 IA1; B-AC3 IA2; B-AC4 `no-segments`/`no-lap-distance` statuses emitted; B-AC5 invalid lap never sets reference; B-AC6 no negative times after rewind.
