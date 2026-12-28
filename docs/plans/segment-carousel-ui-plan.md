# Segment carousel UI plan

Contract: [segment carousel contract](segment-carousel-contract.md). Backend: [backend plan](segment-carousel-backend-plan.md).

## Scope

Owned: `packages/shared/overlays/layout.ts` (`segments` id + size), new `apps/client/src/lib/overlay-widgets/segments.ts` (projection), new `apps/client/src/components/streaming/widgets/SegmentsWidget.tsx`, registration in `StreamOverlay.tsx`, availability/semantics maps, sample data, practice starter preset, `apps/client/messages/en.json`, story, e2e spec.

## Tasks

- U1 Register widget id, size, availability, sample data.
- U2 Projection `projectSegments(frame)` -> waiting | unsupported | live view model (visible window around `activeIndex`, tones).
- U3 Carousel component using `TimingWidgetFrame`/`TIMING_PANEL`, CSS transform transition, forward wrap.
- U4 English copy; other locales via translation pass.
- U5 Playwright overlay spec covering IA3/IA4 with a contract-conforming frame.

## Acceptance

U-AC1 widget selectable in layout editor; U-AC2 IA3; U-AC3 IA4; U-AC4 waiting state without frame; U-AC5 wrap last->first scrolls forward.
