import { describe, expect, test } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import { RaceEngineerTriggerCatalog } from "@raceiq/live-engineer-core/race-engineer-triggers/catalog";

const resolved = (semanticId: string, value: unknown): ResolvedValue<unknown> => ({
  semanticId, value, unit: null, mappingStatus: "direct", state: "ok", confidence: 1, freshness: "fresh",
  confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 },
  provenance: {} as ResolvedValue<unknown>["provenance"], schemaVersion: "test", limitations: [],
});

const race = { "session.session-type": "race", "race.is-race-on": true };

const sessionEnd = (catalog: RaceEngineerTriggerCatalog, sequence: number, simulator: GameId, values: Record<string, unknown>) => {
  const entries = Object.entries({ ...race, ...values });
  const source: LiveResolvedSemanticFrame = {
    simulator, sessionId: 1, streamId: "s", sequence,
    observedAt: { domain: "wall-clock", milliseconds: sequence * 1000 },
    ids: entries.map(([id]) => id), values: entries.map(([id, value]) => resolved(id, value)),
  };
  return catalog.consume(source).events
    .filter((event) => event.family === "SessionEndMessages")
    .map((event) => ({ eventKey: event.eventKey, payload: event.payload }));
};

describe("game switch through one catalog", () => {
  test("a checkered flag armed in acc does not leak into lmu, which fires only its own finish", () => {
    const catalog = new RaceEngineerTriggerCatalog();
    const acc = { "session.session-state": 5, "race.flag-status": "green", "timing.lap-number": 10, "race.race-position": 4 };
    let sequence = 0;
    sessionEnd(catalog, sequence++, "acc", acc);
    expect(sessionEnd(catalog, sequence++, "acc", { ...acc, "race.flag-status": "checkered" })).toEqual([]);

    const lmu = { "race.finish-status": 0, "timing.lap-number": 10, "race.race-position": 6 };
    expect(sessionEnd(catalog, sequence++, "lmu", lmu)).toEqual([]);
    expect(sessionEnd(catalog, sequence++, "lmu", { ...lmu, "timing.lap-number": 11 })).toEqual([]);
    expect(sessionEnd(catalog, sequence++, "lmu", { ...lmu, "timing.lap-number": 11, "race.finish-status": 1 }))
      .toEqual([{ eventKey: "race-finished", payload: { position: 6 } }]);
    expect(sessionEnd(catalog, sequence++, "lmu", { ...lmu, "timing.lap-number": 12, "race.finish-status": 1 })).toEqual([]);
  });

  test("a finished lmu race does not suppress or pre-fire acc's finish after switching", () => {
    const catalog = new RaceEngineerTriggerCatalog();
    const lmu = { "race.finish-status": 0, "timing.lap-number": 10, "race.race-position": 6 };
    let sequence = 0;
    sessionEnd(catalog, sequence++, "lmu", lmu);
    expect(sessionEnd(catalog, sequence++, "lmu", { ...lmu, "race.finish-status": 1 })).toEqual([{ eventKey: "race-finished", payload: { position: 6 } }]);

    const acc = { "session.session-state": 5, "race.flag-status": "green", "timing.lap-number": 10, "race.race-position": 4 };
    expect(sessionEnd(catalog, sequence++, "acc", acc)).toEqual([]);
    expect(sessionEnd(catalog, sequence++, "acc", { ...acc, "race.flag-status": "checkered" })).toEqual([]);
    expect(sessionEnd(catalog, sequence++, "acc", { ...acc, "race.flag-status": "checkered", "timing.lap-number": 11 }))
      .toEqual([{ eventKey: "race-finished", payload: { position: 4 } }]);
  });
});
