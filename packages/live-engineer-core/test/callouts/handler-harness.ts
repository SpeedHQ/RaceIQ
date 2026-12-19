import type { GameId } from "@raceiq/shared/games/ids";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import type { RaceEngineerTriggerContextV1 } from "../../src/race-engineer-triggers/contracts";
import { RaceEngineerTriggerFrame } from "../../src/race-engineer-triggers/frame";
import type { AnyHandler, CalloutEventId, Handler } from "../../src/callouts/types";

export interface EmittedDraft {
  variant: string;
  payload: unknown;
  severity: string;
  evidenceSemanticIds: readonly string[];
  subjectId?: string;
}

export interface HandlerStep {
  values: Readonly<Record<string, unknown>>;
  sessionTimeMs: number;
  context?: Partial<Omit<RaceEngineerTriggerContextV1, "simulator">>;
}

const resolvedValue = (semanticId: string, value: unknown): ResolvedValue<unknown> => ({
  semanticId, value, unit: null, mappingStatus: "direct", state: "ok", confidence: 1, freshness: "fresh",
  confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 },
  provenance: {} as ResolvedValue<unknown>["provenance"], schemaVersion: "test", limitations: [],
}) as ResolvedValue<unknown>;

interface HandlerRun {
  emitted: EmittedDraft[][];
  readIds: ReadonlySet<string>;
}

export function runHandlerSteps(game: GameId, handler: Extract<AnyHandler, { kind: "frame" }>, steps: readonly HandlerStep[]): HandlerRun {
  const state = handler.createState();
  const readIds = new Set<string>();
  const emitted: EmittedDraft[][] = [];
  let sequence = 0;
  for (const step of steps) {
    const entries = Object.entries(step.values).filter(([, value]) => value !== undefined);
    const source = {
      simulator: game, sessionId: 1, streamId: `${game}-handler`, sequence: sequence++,
      observedAt: { domain: "wall-clock", milliseconds: step.sessionTimeMs },
      ids: entries.map(([id]) => id), values: entries.map(([id, value]) => resolvedValue(id, value)),
    } as LiveResolvedSemanticFrame;
    const real = new RaceEngineerTriggerFrame(source);
    const frame = {
      ok: (id: string) => { readIds.add(id); return real.ok(id); },
      hasFresh: (id: string) => { readIds.add(id); return real.hasFresh(id); },
      resolved: (id: string) => { readIds.add(id); return real.resolved(id); },
    };
    const { simulator: _simulator, ...context } = { ...real.context(), ...step.context };
    const drafts: EmittedDraft[] = [];
    (handler as Handler<CalloutEventId, never, never, never, never, unknown>).run(
      { frame, context, sessionTimeMs: step.sessionTimeMs } as never,
      state,
      (variant, payload, severity, evidenceSemanticIds, subjectId) => {
        drafts.push({ variant, payload, severity, evidenceSemanticIds, ...(subjectId === undefined ? {} : { subjectId }) });
      },
    );
    emitted.push(drafts);
  }
  return { emitted, readIds };
}
