import { client } from "@raceiq/db";
import type { DurableEventInput, EventExecutor, PipelineEvent, PipelineEventSource } from "./contracts";

export async function recordEvents<P>(inputs: DurableEventInput<P>[], executor: EventExecutor = client): Promise<PipelineEvent<P>[]> {
  const stored: PipelineEvent<P>[] = [];
  for (const input of inputs) {
    const createdAt = input.createdAt ?? new Date().toISOString();
    const result = await executor.execute({
      sql: `INSERT INTO events(source, type, session_id, lap, dedupe_key, payload, created_at)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT(session_id, source, dedupe_key) DO NOTHING`,
      args: [input.source, input.type, input.sessionId, input.lap, input.dedupeKey, JSON.stringify(input.payload), createdAt],
    });
    if (result.rowsAffected === 0 || result.lastInsertRowid == null) continue;
    stored.push({ id: String(result.lastInsertRowid), source: input.source, type: input.type, durable: true, sessionId: input.sessionId, lap: input.lap, createdAt, payload: input.payload });
  }
  return stored;
}

export async function updateEventPayload(sessionId: number, source: PipelineEventSource, dedupeKey: string, payload: unknown, executor: EventExecutor = client): Promise<void> {
  const encoded = JSON.stringify(payload);
  await executor.execute({
    sql: "UPDATE events SET payload = ? WHERE session_id = ? AND source = ? AND dedupe_key = ? AND payload <> ?",
    args: [encoded, sessionId, source, dedupeKey, encoded],
  });
}

export async function listEvents(query: { sessionId: number; source?: PipelineEventSource }): Promise<PipelineEvent[]> {
  const result = query.source === undefined
    ? await client.execute({
      sql: "SELECT id, source, type, lap, created_at, payload FROM events WHERE session_id = ? ORDER BY id ASC",
      args: [query.sessionId],
    })
    : await client.execute({
      sql: "SELECT id, source, type, lap, created_at, payload FROM events WHERE session_id = ? AND source = ? ORDER BY id ASC",
      args: [query.sessionId, query.source],
    });
  return result.rows.map((row) => ({
    id: String(row.id),
    source: String(row.source) as PipelineEventSource,
    type: String(row.type),
    durable: true,
    sessionId: query.sessionId,
    lap: row.lap === null ? null : Number(row.lap),
    createdAt: String(row.created_at),
    payload: JSON.parse(String(row.payload)) as unknown,
  }));
}
