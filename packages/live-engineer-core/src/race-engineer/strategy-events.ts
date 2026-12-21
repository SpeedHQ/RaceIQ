import type { RaceEventV1 } from "../race-events/contracts";
import { raceEventSource } from "../race-events/contracts";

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

export function strategyEventToRaceEvent(event: StrategyEventInput, anchor?: StrategyTriggerAnchor): RaceEventV1 | null {
  if (!Number.isInteger(event.id)) return null;
  return {
    eventId: `strategy/${event.sessionId}/${event.id}`,
    family: "Strategy",
    eventKey: event.eventKey,

    payload: { ...event.payload },
    evidenceSemanticIds: [],
    sessionId: anchor?.sessionId ?? String(event.sessionId),
    timelineEpoch: anchor?.timelineEpoch ?? 0,
    sourceSequence: anchor?.sourceSequence ?? event.id,
    sessionTimeMs: anchor?.sessionTimeMs ?? 0,
    source: raceEventSource("Strategy"),
  };
}

export const strategyEventPriority = (severity: StrategyEventInput["severity"]): "high" | "normal" | "low" =>
  severity === "critical" ? "high" : severity === "warning" ? "normal" : "low";
