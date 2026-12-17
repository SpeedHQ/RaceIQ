import type { RaceEngineerTriggerEventV1 } from "./contracts";
import { raceEngineerSource } from "./contracts";

export interface StrategyEventInput {
  id: number;
  sessionId: number;
  lap: number;
  at: string;
  eventKey: string;
  severity: "critical" | "warning" | "info";
  payload: Readonly<Record<string, string | number | boolean | null>>;
}

export interface StrategyTriggerAnchor {
  sessionId: string;
  timelineEpoch: number;
  sourceSequence: number;
  sessionTimeMs: number;
}

export function strategyEventToTrigger(event: StrategyEventInput, anchor?: StrategyTriggerAnchor): RaceEngineerTriggerEventV1 | null {
  if (!Number.isInteger(event.id)) return null;
  return {
    triggerId: `strategy/${event.sessionId}/${event.id}`,
    family: "Strategy",
    eventKey: event.eventKey,
    severity: event.severity,
    payload: { ...event.payload },
    evidenceSemanticIds: [],
    sessionId: anchor?.sessionId ?? String(event.sessionId),
    timelineEpoch: anchor?.timelineEpoch ?? 0,
    sourceSequence: anchor?.sourceSequence ?? event.id,
    sessionTimeMs: anchor?.sessionTimeMs ?? 0,
    source: raceEngineerSource("Strategy"),
  };
}
