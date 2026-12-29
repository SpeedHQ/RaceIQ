# Session events: backend plan

Contract: [session-events-contract.md](session-events-contract.md) · UI: [session-events-ui-plan.md](session-events-ui-plan.md)

ADR: [Decision record](../adr/0025-session-events-derived-at-render.md)

Status: approved.

## Scope

Store the game's event ID and the driver's correction, and expose both. Grouping itself lives in the UI plan. No events table and no backfill: old recordings have a null `sourceEventId` and follow the rules.

## Tasks

1. **Schema.** Add nullable `source_event_id` and `event_boundary` to `packages/db/schema.ts`. Append the next migration in `packages/db/migrations.ts` (102 at the time of writing). Restrict `event_boundary` to `start` and `join`.
2. **Queries.** In `packages/backend-core/db/session-queries.ts`, let `insertSession` accept a source event ID, return both fields from `getSessions`, and add a boundary update that reports a missing session.
3. **Types.** Add both fields to `SessionMeta` in `packages/shared/racing/sessions/types.ts`.
4. **Route.** Add the PATCH route to `packages/sessions-page/server/session-routes.ts`, beside the favourite route.
5. **iRacing.** Pass `subSessionId` as the source event ID, with 0 treated as null. Pass its session type too: `startNewSession` in `packages/game-sdk/src/lap-detection/detector.ts` currently reads only F1, LMU and AMS2.
6. **F1 25.** Decode the weekend link identifier at the offset documented in `packages/game-f1-2025/src/f1-packet-decoders.ts`. Treat 0 or a short packet as null. Confirm on a real recording that practice, qualifying and race share it before using it.
7. **Pipeline.** Carry the value through `DbAdapter.insertSession` and its real, import, null and capturing implementations.

If F1 task 6 cannot be confirmed, leave F1 on the rules and report it.

## Acceptance criteria

- **B1** An existing database migrates with sessions, laps and notes unchanged, and both fields null.
- **B2** PATCH behaves as the contract states for set, clear, repeat, 400 and 404.
- **B3** New iRacing recordings store the session type and event ID.
- **B4** New F1 recordings store the weekend ID, if task 6 is confirmed.
- **B5** Other games store null and record as before.

## Edge cases

| Case | Handling | Criteria |
|---|---|---|
| Event ID arrives after the session starts | Fill it once while null; never replace a set value | B3, B4 |
| Offline iRacing test session, ID 0 | Store null, use the rules | B3 |
| Reprocessing a session | Keep `event_boundary` | B2 |
| Deleting a session with a boundary | The boundary goes with it; the next session follows the rules | B2 |
| Export then import | Boundary is not exported; imported sessions follow the rules | B5 |

## Verification

| Scenario | Covers |
|---|---|
| E2E upgrade: open a pre-migration database, load Sessions | B1 |
| E2E API: PATCH start, join, null, repeat, bad body, unknown ID; reload each time | B2, C5 |
| Recording test: iRacing `.riqdump` with practice then race through the real pipeline into SQLite | B3, C6 |
| Recording test: F1 weekend `.riqdump`, same path | B4, C6 |
| Existing recording tests for the other games | B5 |

iRacing and F1 need recordings covering more than one stage. If none exist, record them first; until then B3 and B4 are unproven.

Run the affected tests, then `bun run typecheck`.
