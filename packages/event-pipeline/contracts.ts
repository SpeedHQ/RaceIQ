import type { InStatement, ResultSet } from "@libsql/client";

export type PipelineEventSource = "race-strategy" | "race-engineer" | "race-events" | "standings";

export interface PipelineEvent<P = unknown> {
  id: string;
  source: PipelineEventSource;
  type: string;
  durable: boolean;
  sessionId: number | null;
  lap: number | null;
  createdAt: string;
  payload: P;
}

export interface DurableEventInput<P = unknown> {
  source: PipelineEventSource;
  type: string;
  sessionId: number;
  lap: number | null;
  dedupeKey: string;
  payload: P;
  createdAt?: string;
}

export type EventExecutor = { execute(stmt: InStatement): Promise<ResultSet> };

export interface EventFilter {
  source?: PipelineEventSource;
  type?: string;
  durable?: boolean;
}
