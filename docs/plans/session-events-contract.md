# Session events contract

Plans: [backend](session-events-backend-plan.md) · [UI](session-events-ui-plan.md)

ADR: [Decision record](../adr/0025-session-events-derived-at-render.md)

Status: approved.

An **event** is a group of sessions a driver thinks of as one outing: practice, qualifying and race, or any one of them. Events are derived when the page renders. They are not stored. An event's ID is the ID of its first session.

## Terms

| Term | Meaning |
|---|---|
| Stage | Practice, qualifying, race, or other (no known session type) |
| Run | One attempt at a stage. Reconnects join the same run |
| Recording | One row in `sessions` |

## API

`GET /api/sessions` adds two fields to `SessionMeta`:

| Field | Type | Meaning |
|---|---|---|
| `sourceEventId` | `string \| null` | The game's own event ID. Null when the game has none or the recording predates this change |
| `eventBoundary` | `"start" \| "join" \| null` | The driver's correction. Null follows the rules below |

`PATCH /api/sessions/:id/event-boundary`

```json
{ "boundary": "start" }
```

- `boundary` is required: `"start"`, `"join"` or `null`. Unknown keys are rejected.
- 200: `{ "ok": true, "sessionId": 1208, "boundary": "start" }`. Repeating a request succeeds and changes nothing.
- 400: invalid ID or body. 404: `{ "error": "Session not found" }`.
- Authentication matches the other `/api/sessions/:id/*` routes.

## Grouping rules

Only sessions with at least one lap, or still processing, are grouped. Sort by `createdAt`, then `id`. Group separately per game and ownership. MoTeC imports, free-roam runs and "other" sessions are always their own event and do not interrupt the sessions around them.

Compare each session with the event before it. The first matching rule wins:

1. Boundary is `start`: new event.
2. Boundary is `join` and the track matches: join. If the track differs, ignore the boundary.
3. Both have a `sourceEventId`: join when equal, otherwise new event.
4. Different track or car: new event.
5. More than 30 minutes after the previous event's last recorded activity: new event. Last activity is the latest session or lap `createdAt`.
6. Earlier stage than the previous session: new event.
7. Race after race, not a reconnect, and the previous run has 3 or more completed laps: new event.
8. Otherwise join.

**Reconnect:** same stage, first lap number is above 1 and not lower than the previous recording's last lap number. A reconnect joins the current run. Any other same-stage session starts a new run.

**Completed lap:** has a time above zero and was not cut short. It may be invalid.

**Best run** for a stage: fastest valid pace lap, then most laps, then earliest.

Finishing position cannot drive rule 7. In the inspected database every positioned race is `provisional`, including short fragments of one race.

## Integration acceptance

- **C1** Practice, qualifying and race in order form one event with three stages.
- **C2** Two races with 3 or more completed laps in the first form two events.
- **C3** An abandoned race start followed by a full race forms one event with two runs.
- **C4** Reconnects at laps 4, 4, 4 and 7 form one run.
- **C5** Split and merge persist after reload and override rules 3 to 8.
- **C6** Different `sourceEventId` values never join by rule. Equal values join across a gap longer than 30 minutes.
