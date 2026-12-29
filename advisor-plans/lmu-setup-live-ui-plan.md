# LMU setups UI plan

Contract: [shared contract](lmu-setup-live-contract.md). Backend: [plan](lmu-setup-live-backend-plan.md).

1. Make `SetupEditor`, its rows, parts and `SetupCarStage` adapter-driven; move AC Evo specifics into an AC Evo adapter (AC6).
2. Add the LMU adapter and the file-backed LMU editor page on the shared editor (AC3, AC4, AC5).
3. Add list, compare, import and guides pages, navigation and socket invalidation (AC1, AC2).
4. Accept LMU in experiment screens and base-setup pickers.
5. E1-E6 in the setups-owned Playwright suite; unit tests for the LMU adapter rows.

Depends on the backend only for final integration.
