import type { RaceEngineerEventFamily } from "@raceiq/shared/telemetry/live/race-engineer-callout-contract";
import type { RaceEventBatchV1 } from "../../race-events/contracts";
import { POLICY_SETTLED_FAMILIES, RACE_EVENT_DETECTORS } from "../../race-events/detector";

const FAMILY_ORDER = new Map<string, number>(RACE_EVENT_DETECTORS.map((descriptor, index) => [descriptor.family, index]));

export const settledEventId = (batch: RaceEventBatchV1, family: RaceEngineerEventFamily, eventKey: string): string => {
  const order = FAMILY_ORDER.get(family)!;
  const preceding = batch.events.filter((event) => !POLICY_SETTLED_FAMILIES.has(event.family) && (FAMILY_ORDER.get(event.family) ?? Infinity) < order).length;
  return `${batch.streamId}/${batch.timelineEpoch}/${batch.sourceSequence}/${family}/${eventKey}/${preceding}`;
};
