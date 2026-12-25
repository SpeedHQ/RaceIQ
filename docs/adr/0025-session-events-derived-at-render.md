---
status: accepted
---
# Session events are derived when shown, not stored

Drivers think of practice, qualifying and race as one outing, but each is recorded as a separate session, and a reconnect adds more. The Sessions page needs to group them.

Decision: the client derives events from the session and lap lists with a pure function. The database stores only the two facts that cannot be derived: the event ID a game reports (`source_event_id`) and the driver's own correction (`event_boundary`, `start` or `join`). There is no events table and no backfill. An event is identified by its first session.

Rationale: most games report no event ID, so grouping is a rule that will improve over time. Deriving it applies each improvement to every old recording without a migration, and deleting or importing sessions cannot leave a stale group behind.

Alternatives: an `events` table filled in at recording time. It would give stable event IDs, but would freeze early grouping mistakes and need repair whenever sessions change; not chosen.

Contract: [Session events contract](../plans/session-events-contract.md)

Plan: [UI plan](../plans/session-events-ui-plan.md) and [backend plan](../plans/session-events-backend-plan.md)
