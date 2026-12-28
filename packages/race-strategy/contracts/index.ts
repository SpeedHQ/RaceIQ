export interface RaceStrategyApiErrorBody {
  error?: string;
  code?: string;
  field?: string;
  limit?: string | null;
  constraint?: string | null;
}

export type RaceStrategyApiResult =
  | { ok: true; data: unknown }
  | { ok: false; status: number; body: RaceStrategyApiErrorBody | null };

/** A strategist tool call as the chat renders it; `result` is untrusted until parsed. */
export interface RaceStrategyToolCall { toolName: string; toolCallId: string; args: unknown; result?: unknown; status: { type: string } }
