import { describe, expect, test } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import { LiveEngineerVoiceEngine } from "@raceiq/live-engineer-core/live-engineer-voice-engine";
import { ProximityRadar, semanticFrameTimeMs } from "../../src/proximity-radar";
import { raceEventSource, type RaceEventBatchV1, type RaceEventV1, type SpotterObservationV1 } from "@raceiq/live-engineer-core/race-events/contracts";
import { extractLiveEngineerSemanticInput } from "@raceiq/live-engineer-core/live-engineer-semantic-input";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";

const ok = (semanticId: string, value: unknown): ResolvedValue<unknown> => ({
  semanticId, value, unit: null, mappingStatus: "direct", state: "ok", confidence: 1, freshness: "fresh",
  confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 },
  provenance: {} as never, schemaVersion: "v7", limitations: [],
});
const missing = (semanticId: string): ResolvedValue<unknown> => ({ ...ok(semanticId, null), state: "missing", confidence: null });
const spotterFact = (semanticFrame: LiveResolvedSemanticFrame, spotter: SpotterObservationV1): RaceEventV1[] => spotter.kind === "none" && !spotter.reset ? [] : [{
  eventKey: "spotter-overlap", family: "Spotter", eventId: `stream/12/${semanticFrame.sequence}/Spotter/spotter-overlap/0`,
  sessionId: "1", timelineEpoch: 12, sourceSequence: semanticFrame.sequence, sessionTimeMs: semanticFrameTimeMs(semanticFrame),
  source: raceEventSource("Spotter"), payload: { ...spotter }, evidenceSemanticIds: [],
}];
const batchOf = (semanticFrame: LiveResolvedSemanticFrame, events: RaceEventV1[], spotter?: SpotterObservationV1 | null): RaceEventBatchV1 => ({
  streamId: semanticFrame.streamId, sessionId: "1", timelineEpoch: 12, sourceSequence: semanticFrame.sequence, sessionTimeMs: semanticFrameTimeMs(semanticFrame),
  context: { simulator: semanticFrame.simulator, sessionActive: true, formation: false, caution: false, pit: false, spectating: false, ...(spotter ? { spotter } : {}) },
  semanticFrame, events: spotter ? [...events, ...spotterFact(semanticFrame, spotter)] : events,
});
const consumeWithRadar = (engine: LiveEngineerVoiceEngine, radar: ProximityRadar, input: LiveResolvedSemanticFrame): void => {
  engine.consume(batchOf(input, [], radar.feed(input, semanticFrameTimeMs(input)).spotter));
  engine.consume(batchOf(input, []));
};
const messagesOfType = (messages: readonly unknown[], type: string): Record<string, unknown>[] =>
  messages.filter((message): message is Record<string, unknown> =>
    typeof message === "object" && message !== null && "type" in message && message.type === type);
const familyOf = (message: unknown): string | undefined => typeof message === "object" && message !== null && "family" in message && typeof message.family === "string" ? message.family : undefined;
const frame = (sequence: number, lap: number, overrides: Record<string, ResolvedValue<unknown>> = {}, simulator: GameId = "acc") => {
  const values: Record<string, unknown> = {
    "identity.player-car-index": 0, "identity.player-car-class-id": "gt3", "identity.player-track-surface": 3,
    "timing.lap-number": lap, "timing.last-lap": 90, "timing.current-lap-valid": true, "race.pit-status": "out", "race.on-pit-road": false,
    "session.session-state": 5, "session.session-type": "practice", "race.competitor.car-index": [0, 1], "race.competitor.connected": [true, true], "race.competitor.driver-id": ["player", "opp"],
    "race.competitor.driver-name": ["Player", "Opponent"], "race.competitor.car-class-id": ["gt3", "gt3"], "race.competitor.car-class-name": ["GT3", "GT3"],
    "race.competitor.laps-complete": [lap, lap], "race.competitor.pit-status": ["out", "out"], "race.competitor.track-location": ["track", "track"],
    "timing.competitor.last-lap-time": [90, 88], "timing.competitor.last-lap-valid": [true, true],
    "race.safety-car-status": false, "race.flag-status": "green", "session.session-flags": 0,
  };
  const ids = [...new Set([...Object.keys(values), ...Object.keys(overrides)])];
  return {
    simulator, sessionId: 1, streamId: "stream", sequence,
    observedAt: { domain: "session" as const, milliseconds: sequence * 1000 }, ids,
    values: ids.map((id) => overrides[id] ?? (id in values ? ok(id, values[id]) : missing(id))),
  };
};

test("unrelated missing semantics do not suppress opponent pace", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  engine.consume(frame(0, 1, { "damage.engine-damage": missing("damage.engine-damage"), "race.safety-car-status": missing("race.safety-car-status") }));
  engine.consume(frame(1, 2, { "damage.engine-damage": missing("damage.engine-damage"), "race.safety-car-status": missing("race.safety-car-status") }));
  expect(emitted.some((message) => (message as { type?: string }).type === "live-engineer-callout")).toBe(true);
});
test("does not benchmark player car against itself", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  const first = {
    "race.competitor.car-index": ok("race.competitor.car-index", [0, 7]),
    "race.competitor.driver-id": ok("race.competitor.driver-id", ["player", "opponent"]),
    "race.competitor.connected": ok("race.competitor.connected", [true, true]),
    "race.competitor.driver-name": ok("race.competitor.driver-name", ["Player", "Opponent"]),
    "race.competitor.car-class-id": ok("race.competitor.car-class-id", ["gt3", "gt3"]),
    "race.competitor.car-class-name": ok("race.competitor.car-class-name", ["GT3", "GT3"]),
    "race.competitor.laps-complete": ok("race.competitor.laps-complete", [1, 1]),
    "race.competitor.pit-status": ok("race.competitor.pit-status", ["on-track", "on-track"]),
    "race.competitor.track-location": ok("race.competitor.track-location", ["track", "track"]),
    "timing.competitor.last-lap-time": ok("timing.competitor.last-lap-time", [60, 88]),
    "timing.competitor.last-lap-valid": ok("timing.competitor.last-lap-valid", [true, true]),
  };
  const second = { ...first, "race.competitor.laps-complete": ok("race.competitor.laps-complete", [2, 2]) };
  engine.consume(frame(0, 1, first));
  engine.consume(frame(1, 2, second));
  const callout = emitted.find((message) => (message as { type?: string }).type === "live-engineer-callout") as { render?: { parameters?: { benchmarkLapTimeMs?: number } } } | undefined;
  expect(callout?.render?.parameters?.benchmarkLapTimeMs).toBe(88_000);
});

test("unavailable required pace field suppresses only opponent pace", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  engine.consume(frame(0, 1, { "timing.competitor.last-lap-valid": missing("timing.competitor.last-lap-valid") }));
  engine.consume(frame(1, 2, { "timing.competitor.last-lap-valid": missing("timing.competitor.last-lap-valid") }));
  expect(emitted).toHaveLength(0);
});
test("F1 remains silent without complete player pace identity or a spotter branch", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  engine.consume(frame(0, 1, {
    "identity.player-car-index": missing("identity.player-car-index"),
    "race.competitor.car-index": ok("race.competitor.car-index", [0, 1]),
    "race.competitor.connected": ok("race.competitor.connected", [true, true]),
    "motion.competitor.position-x": ok("motion.competitor.position-x", [0, 2.2]),
    "race.competitor.pit-status": ok("race.competitor.pit-status", ["on-track", "on-track"]),
    "motion.competitor.position-z": ok("motion.competitor.position-z", [0, -1]),
    "motion.competitor.speed": ok("motion.competitor.speed", [20, 20]),
    "motion.position-x": ok("motion.position-x", 0),
    "motion.position-z": ok("motion.position-z", 0),
    "motion.speed": ok("motion.speed", 20),
    "motion.yaw": ok("motion.yaw", 0),
  }, "f1-2025"));
  engine.consume(frame(1, 2, {
    "identity.player-car-index": missing("identity.player-car-index"),
    "race.competitor.car-index": ok("race.competitor.car-index", [0, 1]),
    "race.competitor.connected": ok("race.competitor.connected", [true, true]),
    "motion.competitor.position-x": ok("motion.competitor.position-x", [0, 2.2]),
    "race.competitor.pit-status": ok("race.competitor.pit-status", ["on-track", "on-track"]),
    "motion.competitor.position-z": ok("motion.competitor.position-z", [0, -1]),
    "motion.competitor.speed": ok("motion.competitor.speed", [20, 20]),
    "motion.position-x": ok("motion.position-x", 0),
    "motion.position-z": ok("motion.position-z", 0),
    "motion.speed": ok("motion.speed", 20),
    "motion.yaw": ok("motion.yaw", 0),
  }, "f1-2025"));
  expect(emitted).toHaveLength(0);
});

test("F1 pace falls back to car index identity and follows a lap time with overall pace", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  const pace = (laps: readonly number[]) => ({
    "identity.player-car-index": ok("identity.player-car-index", 0),
    "identity.player-car-class-id": ok("identity.player-car-class-id", "formula-0"),
    "race.competitor.car-index": ok("race.competitor.car-index", [0, 1]),
    "race.competitor.driver-id": missing("race.competitor.driver-id"),
    "race.competitor.driver-name": ok("race.competitor.driver-name", ["Player", "Opponent"]),
    "race.competitor.car-class-id": ok("race.competitor.car-class-id", ["formula-0", "formula-0"]),
    "race.competitor.car-class-name": ok("race.competitor.car-class-name", ["F1", "F1"]),
    "race.competitor.laps-complete": ok("race.competitor.laps-complete", laps),
    "race.competitor.pit-status": ok("race.competitor.pit-status", ["out", "out"]),
    "timing.competitor.last-lap-time": ok("timing.competitor.last-lap-time", [90, 88]),
    "timing.competitor.last-lap-valid": ok("timing.competitor.last-lap-valid", [true, true]),
  });
  engine.consume(frame(0, 1, pace([1, 1]), "f1-2025"));
  engine.consume(frame(1, 2, pace([2, 2]), "f1-2025"));
  expect(messagesOfType(emitted, "live-engineer-callout")).toContainEqual(expect.objectContaining({
    family: "opponent-pace",
    render: expect.objectContaining({ parameters: expect.objectContaining({ scope: "overall", deltaMs: 2_000 }) }),
  }));
});

test("chains lap time and pace without repeating the lap lead", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  const batch = (semanticFrame: LiveResolvedSemanticFrame, events: readonly RaceEventV1[]) => ({
    streamId: semanticFrame.streamId,
    sessionId: "1",
    timelineEpoch: 1,
    sourceSequence: semanticFrame.sequence,
    sessionTimeMs: semanticFrame.sequence * 1000,
    context: { simulator: "acc" as const, sessionActive: true, formation: false, caution: false, pit: false, spectating: false },
    semanticFrame,
    events,
  });
  const pace = (laps: readonly number[]) => ({
    "identity.player-car-index": ok("identity.player-car-index", 0),
    "identity.player-car-class-id": ok("identity.player-car-class-id", "formula-0"),
    "race.competitor.car-index": ok("race.competitor.car-index", [0, 1]),
    "race.competitor.driver-id": missing("race.competitor.driver-id"),
    "race.competitor.driver-name": ok("race.competitor.driver-name", ["Player", "Opponent"]),
    "race.competitor.car-class-id": ok("race.competitor.car-class-id", ["formula-0", "formula-0"]),
    "race.competitor.car-class-name": ok("race.competitor.car-class-name", ["F1", "F1"]),
    "race.competitor.laps-complete": ok("race.competitor.laps-complete", laps),
    "race.competitor.pit-status": ok("race.competitor.pit-status", ["out", "out"]),
    "timing.competitor.last-lap-time": ok("timing.competitor.last-lap-time", [90, 88]),
    "timing.competitor.last-lap-valid": ok("timing.competitor.last-lap-valid", [true, true]),
  });
  engine.consume(batch(frame(0, 1, pace([1, 1]), "f1-2025"), []));
  engine.consume(batch(frame(1, 2, pace([2, 2]), "f1-2025"), [{
    eventKey: "lap-completed",
    family: "LapTimes" as const,
    eventId: "stream/1/0/LapTimes/lap-completed/0",
    sessionId: "1",
    timelineEpoch: 1,
    sourceSequence: 0,
    sessionTimeMs: 1_000,
    source: raceEventSource("LapTimes"),
    payload: { lap: 1, time: 90.5 },
    evidenceSemanticIds: ["timing.lap-number", "timing.last-lap"],
  }]));
  expect(messagesOfType(emitted, "live-engineer-voice-line")).toHaveLength(0);
  engine.consume(batch(frame(2, 2, pace([2, 2]), "f1-2025"), []));
  const voiceLines = messagesOfType(emitted, "live-engineer-voice-line");
  expect(voiceLines).toHaveLength(1);
  expect(voiceLines[0]?.segmentIds).toEqual([
    "lap.lead.your-lap-was",
    "lap.body.1-30",
    "lap.tenth.5",
    "number.integer.2",
    "pace.tail.seconds-off-overall",
  ]);
  const lapText = (messagesOfType(emitted, "live-engineer-callout").find((m) => m.family === "race-engineer") as { render: { text: string } }).render.text;
  const chainedText = String(voiceLines[0]?.text ?? "");
  expect(chainedText).toStartWith(lapText.replace(/\.$/, ""));
  expect(chainedText.length).toBeGreaterThan(lapText.length + 1);
});

test("ACC broadcast semantics emit pace and spotter callouts", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ spotterTiming: { alongsideHoldMs: 0 }, emit: (message) => emitted.push(message) });
  const radar = new ProximityRadar();
  const make = (sequence: number, lap: number) => {
    const values: Record<string, unknown> = {
      "identity.player-car-index": 0, "identity.player-car-class-id": "gt3", "identity.player-track-surface": 3,
      "timing.lap-number": lap, "timing.last-lap": 90, "timing.current-lap-valid": true, "race.pit-status": "out",
      "session.session-state": 5, "session.session-type": "practice", "race.competitor.car-index": [0, 1], "race.competitor.connected": [true, true], "race.competitor.driver-id": ["p", "o"],
      "race.competitor.driver-name": ["Player", "Opponent"], "race.competitor.car-class-id": ["gt3", "gt3"], "race.competitor.car-class-name": ["GT3", "GT3"],
      "race.competitor.laps-complete": [lap, lap], "race.competitor.pit-status": ["out", "out"], "race.competitor.track-location": ["track", "track"],
      "timing.competitor.last-lap-time": [90, 88], "timing.competitor.last-lap-valid": [true, true],
      "motion.position-x": 0, "motion.position-z": 0, "motion.speed": 20, "motion.yaw": 0,
      "motion.competitor.position-x": [0, 2.2], "motion.competitor.position-z": [-sequence * 10, -sequence * 10 - 1], "motion.competitor.speed": [20, 20],
    };
    const ids = Object.keys(values);
    return { simulator: "acc" as const, sessionId: 1, streamId: "acc", sequence, observedAt: { domain: "session" as const, milliseconds: sequence * 1000 }, ids, values: ids.map((id) => ok(id, values[id])) };
  };
  consumeWithRadar(engine, radar, make(0, 1));
  consumeWithRadar(engine, radar, make(1, 2));
  expect(emitted.some((message) => familyOf(message) === "spotter")).toBe(true);
  expect(emitted.some((message) => familyOf(message) === "opponent-pace")).toBe(true);
});
test("invalidity remains latched when pace disappears during lap", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  engine.consume(frame(0, 1));
  engine.consume(frame(1, 1, { "timing.current-lap-valid": ok("timing.current-lap-valid", false), "race.competitor.connected": missing("race.competitor.connected") }));
  engine.consume(frame(2, 2));
  expect(emitted.filter((message) => familyOf(message) === "opponent-pace")).toHaveLength(0);
});

test("pace comparison recovers at the next valid lap boundary after transient source loss", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  engine.consume(frame(0, 1));
  engine.consume(frame(1, 2, { "race.competitor.connected": missing("race.competitor.connected") }));
  engine.consume(frame(2, 3));
  expect(messagesOfType(emitted, "live-engineer-callout")).toContainEqual(expect.objectContaining({
    family: "opponent-pace",
    render: expect.objectContaining({ parameters: expect.objectContaining({ playerLapNumber: 2 }) }),
  }));
});

test("FM remains silent while registered engineer games can dispatch", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  engine.consume(frame(0, 1, {}, "fm-2023"));
  engine.consume(frame(1, 2, {}, "fm-2023"));
  expect(emitted).toHaveLength(0);
});

test("iRacing native Spotter emits a V3 callout", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ spotterTiming: { alongsideHoldMs: 0 }, emit: (message) => emitted.push(message) });
  consumeWithRadar(engine, new ProximityRadar(), frame(0, 1, { "identity.car-left-right": ok("identity.car-left-right", 4) }, "iracing"));
  const lines = messagesOfType(emitted, "live-engineer-voice-line");
  expect(lines.map(line => line.segmentIds)).toEqual([["spotter.car-left", "spotter.car-right"]]);
  expect(emitted.some((message) => familyOf(message) === "spotter")).toBe(true);
});
test("ACC fuel-low structured trigger emits matching V3 callout and voice line", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  const semanticFrame = frame(7, 3);
  engine.consume({
    streamId: semanticFrame.streamId,
    sessionId: "1",
    timelineEpoch: 12,
    sourceSequence: 7,
    sessionTimeMs: 3456,
    context: { simulator: "acc", sessionActive: true, formation: false, caution: false, pit: false, spectating: false },
    semanticFrame,
    events: [{
      eventKey: "fuel-low",
      family: "Fuel",
            eventId: "stream/12/7/Fuel/fuel-low/0",
      sessionId: "1",
      timelineEpoch: 12,
      sourceSequence: 7,
      sessionTimeMs: 3456,
      source: raceEventSource("Fuel"),
      payload: {},
      evidenceSemanticIds: [],
    }],
  });
  const callouts = messagesOfType(emitted, "live-engineer-callout");
  const lines = messagesOfType(emitted, "live-engineer-voice-line");
  expect(callouts).toHaveLength(1);
  expect(lines).toHaveLength(1);
  expect(callouts[0]).toMatchObject({ family: "race-engineer", sessionId: "1", timelineEpoch: 12, sourceSequence: 7, expiresSessionTimeMs: 3456 + 12_000, render: { renderingVersion: "race-engineer-v1", parameters: { triggerFamily: "Fuel", eventKey: "fuel-low" } } });
  expect(lines[0]).toMatchObject({ sessionId: "1", timelineEpoch: 12, sourceSequence: 7 });
  expect(lines[0]?.text).toBe((callouts[0] as { render: { text: string } }).render.text);
});

test("automatic speech keeps player lap callouts and suppresses low-value position and opponent completion chatter", () => {
  const emitted: unknown[] = [];
  const candidates: string[] = [];
  const engine = new LiveEngineerVoiceEngine({
    emit: (message) => emitted.push(message),
    onCandidate: (candidate) => candidates.push(candidate.actionKey),
  });
  const semanticFrame = frame(8, 2);
  const event = (eventKey: string, family: "Position" | "Opponents" | "LapTimes", payload: Record<string, number>, ordinal: number) => ({
    eventKey,
    family,
    eventId: `stream/12/8/${family}/${eventKey}/${ordinal}`,
    sessionId: "1",
    timelineEpoch: 12,
    sourceSequence: 8,
    sessionTimeMs: 4_000,
    source: raceEventSource(family),
    payload,
    evidenceSemanticIds: [],
  });
  engine.consume({
    streamId: semanticFrame.streamId,
    sessionId: "1",
    timelineEpoch: 12,
    sourceSequence: 8,
    sessionTimeMs: 4_000,
    context: { simulator: "acc", sessionActive: true, formation: false, caution: false, pit: false, spectating: false },
    semanticFrame,
    events: [
      event("position-changed", "Position", { position: 2 }, 0),
      event("position-changed", "Position", { position: 3, previous: 2 }, 3),
      event("opponent-lap-completed", "Opponents", { competitorIndex: 1, lap: 2 }, 1),
      event("lap-completed", "LapTimes", { lap: 1, time: 90.5 }, 2),
    ],
  });
  expect(candidates).toEqual(["lap-completed"]);
  expect(messagesOfType(emitted, "live-engineer-callout")).toEqual([
    expect.objectContaining({ render: expect.objectContaining({ textKey: "lap-completed" }) }),
  ]);
  expect(messagesOfType(emitted, "live-engineer-voice-line")).toHaveLength(1);
});

const positionHarness = () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ spotterTiming: { alongsideHoldMs: 0 }, emit: (message) => emitted.push(message) });
  let ordinal = 0;
  const step = (sequence: number, change?: { position: number; previous: number }, overrides: Record<string, ResolvedValue<unknown>> = {}, spotter?: SpotterObservationV1) => {
    const semanticFrame = frame(sequence, 2, overrides);
    engine.consume({
      streamId: semanticFrame.streamId,
      sessionId: "1",
      timelineEpoch: 12,
      sourceSequence: sequence,
      sessionTimeMs: sequence * 1000,
      context: { simulator: "acc", sessionActive: true, formation: false, caution: false, pit: false, spectating: false, ...(spotter ? { spotter } : {}) },
      semanticFrame,
      events: [...(spotter ? spotterFact(semanticFrame, spotter) : []), ...(change ? [{
        eventKey: "position-changed",
        family: "Position",
            eventId: `stream/12/${sequence}/Position/position-changed/${ordinal++}`,
        sessionId: "1",
        timelineEpoch: 12,
        sourceSequence: sequence,
        sessionTimeMs: sequence * 1000,
        source: raceEventSource("Position"),
        payload: change,
        evidenceSemanticIds: [],
      } as RaceEventV1] : [])],
    });
    return semanticFrame;
  };
  const lines = () => messagesOfType(emitted, "live-engineer-voice-line").map((line) => String(line.text));
  return { engine, step, lines };
};

const PLAIN_P_FOUR = /^(Now |You're )?P four( now)?\.$/;
/** Player drives +Z at 50 m/s; each rival is given by index, distance ahead and sideways offset. */
const trackFrame = (sequence: number, rivals: readonly (readonly [car: number, aheadM: number, sideM?: number])[], extra: Record<string, unknown> = {}) =>
  Object.fromEntries(Object.entries({
    "race.competitor.car-index": [0, ...rivals.map(([car]) => car)],
    "race.competitor.connected": [true, ...rivals.map(() => true)],
    "race.competitor.pit-status": ["out", ...rivals.map(() => "out")],
    "motion.competitor.position-x": [0, ...rivals.map(([, , side]) => side ?? 3)],
    "motion.competitor.position-z": [sequence * 50, ...rivals.map(([, ahead]) => sequence * 50 + ahead)],
    ...extra,
  }).map(([id, value]) => [id, ok(id, value)]));

test("a place gained because a car left the race is called without praise", () => {
  const { step, lines } = positionHarness();
  for (const sequence of [7, 8, 9]) step(sequence, undefined, trackFrame(sequence, [[1, 12], [2, -20]]));
  step(10, { position: 4, previous: 5 }, trackFrame(10, [[2, -20]]));
  for (const sequence of [11, 12, 13]) step(sequence, undefined, trackFrame(sequence, [[2, -20]]));
  expect(lines()).toEqual([expect.stringMatching(PLAIN_P_FOUR)]);
});

test("one real pass and one car leaving counts as one place gained", () => {
  const { step, lines } = positionHarness();
  step(7, undefined, trackFrame(7, [[1, 12], [2, 30]]));
  step(8, undefined, trackFrame(8, [[1, 5], [2, 30]]));
  step(9, undefined, trackFrame(9, [[1, -5], [2, 30]]));
  step(10, { position: 3, previous: 5 }, trackFrame(10, [[1, -12]]));
  for (const sequence of [11, 12, 13]) step(sequence, undefined, trackFrame(sequence, [[1, -15]]));
  expect(lines()).toHaveLength(1);
  expect(lines()[0]).toMatch(/P three/);
  expect(lines()[0]).toMatch(/pass|move/i);
});

test("a pass that was lost again does not praise a later leaver", () => {
  const { step, lines } = positionHarness();
  [12, 5, -5, 5, 12].forEach((ahead, index) => step(4 + index, undefined, trackFrame(4 + index, [[1, ahead]])));
  step(10, { position: 4, previous: 5 }, trackFrame(10, []));
  for (const sequence of [11, 12, 13]) step(sequence, undefined, trackFrame(sequence, []));
  expect(lines()).toEqual([expect.stringMatching(PLAIN_P_FOUR)]);
});

test("driving past a car that is slow, in the pits, or going the other way is not a pass", () => {
  const slow = (sequence: number) => trackFrame(sequence, [[1, (8.5 - sequence) * 35]]);
  const oncoming = (sequence: number) => trackFrame(sequence, [[1, (8.5 - sequence) * 75]]);
  const pit = (sequence: number) => trackFrame(sequence, [[1, (8.5 - sequence) * 12]], { "race.competitor.pit-status": ["out", "in_pit"] });
  for (const scene of [slow, oncoming, pit]) {
    const { step, lines } = positionHarness();
    for (const sequence of [6, 7, 8, 9]) step(sequence, undefined, scene(sequence));
    step(10, { position: 4, previous: 5 }, trackFrame(10, []));
    for (const sequence of [11, 12, 13]) step(sequence, undefined, trackFrame(sequence, []));
    expect(lines()).toEqual([expect.stringMatching(PLAIN_P_FOUR)]);
  }
});

test("a relative gap changing sign proves a pass, a vanished gap does not", () => {
  for (const [after, expected] of [[1, /pass|move/i], [null, PLAIN_P_FOUR]] as const) {
    const { step, lines } = positionHarness();
    const gap = (value: number | null) => ({ "timing.competitor.relative-gap": ok("timing.competitor.relative-gap", [0, value]) });
    step(8, undefined, gap(-1));
    step(9, undefined, gap(after));
    step(10, { position: 4, previous: 5 }, gap(after));
    for (const sequence of [11, 12, 13]) step(sequence, undefined, gap(after));
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatch(expected);
  }
});

test("a gained position is called out with pass encouragement once it has held", () => {
  const { step, lines } = positionHarness();
  step(8, undefined, trackFrame(8, [[1, 5]]));
  step(9, undefined, trackFrame(9, [[1, 2]]));
  step(10, { position: 4, previous: 5 }, trackFrame(10, [[1, -5]]));
  step(11);
  step(12);
  expect(lines()).toEqual([]);
  step(13);
  expect(lines()).toHaveLength(1);
  expect(lines()[0]).toMatch(/P four/);
  expect(lines()[0]).toMatch(/pass|move/i);
  step(14);
  expect(lines()).toHaveLength(1);
});

test("position swaps during a fight stay silent until the gain settles", () => {
  const { step, lines } = positionHarness();
  step(10, { position: 4, previous: 5 });
  step(11, { position: 5, previous: 4 });
  for (let sequence = 12; sequence <= 14; sequence += 1) step(sequence);
  expect(lines()).toEqual([]);
  step(15, undefined, trackFrame(15, [[1, 5], [2, 8]]));
  step(16, undefined, trackFrame(16, [[1, 2], [2, 5]]));
  step(17, { position: 4, previous: 5 }, trackFrame(17, [[1, -5], [2, 2]]));
  step(18, { position: 3, previous: 4 }, trackFrame(18, [[1, -8], [2, -5]]));
  step(20);
  expect(lines()).toEqual([]);
  step(21);
  expect(lines()).toHaveLength(1);
  expect(lines()[0]).toMatch(/^(Gained two places, P three|Up two, P three|P three, up two)\./);
});

test("spotter activity holds a position gain until the spotter has been quiet", () => {
  const { step, lines } = positionHarness();
  step(10, { position: 4, previous: 5 });
  step(12, undefined, {}, { kind: "sides", left: ["opp"], right: [], reset: false });
  const spotterLines = lines().length;
  step(13);
  step(14);
  expect(lines()).toHaveLength(spotterLines);
  step(15);
  expect(lines()).toHaveLength(spotterLines + 1);
  expect(lines().at(-1)).toMatch(/P four/);
});

test("a gain is not called out while the driver is still close behind several cars", () => {
  const { step, lines } = positionHarness();
  const pack = {
    "race.competitor.car-index": ok("race.competitor.car-index", [0, 1, 2]),
    "race.competitor.position": ok("race.competitor.position", [4, 3, 2]),
    "motion.competitor.position-x": ok("motion.competitor.position-x", [0, 0, 0]),
    "motion.competitor.position-z": ok("motion.competitor.position-z", [0, 15, 30]),
  };
  step(10, { position: 4, previous: 5 }, pack);
  for (let sequence = 11; sequence <= 15; sequence += 1) step(sequence, undefined, pack);
  expect(lines()).toEqual([]);
  const spreadOut = { ...pack, "motion.competitor.position-z": ok("motion.competitor.position-z", [0, 15, 300]) };
  step(16, undefined, spreadOut);
  expect(lines()).toHaveLength(1);
});

test("structured batch epoch remains authoritative across reset and stream changes", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ spotterTiming: { alongsideHoldMs: 0 }, emit: (message) => emitted.push(message) });
  const makeBatch = (streamId: string, epoch: number, sequence: number) => {
    const semanticFrame = { ...frame(sequence, 1), streamId };
    return {
      streamId, sessionId: "1", timelineEpoch: epoch, sourceSequence: sequence, sessionTimeMs: sequence * 100,
      context: { simulator: "acc" as const, sessionActive: true, formation: false, caution: false, pit: false, spectating: false },
      semanticFrame,
      events: [{
        eventKey: "fuel-low", family: "Fuel" as const,
        eventId: `${streamId}/${epoch}/${sequence}`, sessionId: "1", timelineEpoch: epoch,
        sourceSequence: sequence, sessionTimeMs: sequence * 100, source: raceEventSource("Fuel"),
        payload: {}, evidenceSemanticIds: [],
      }],
    };
  };
  engine.consume(makeBatch("one", 4, 1));
  engine.reset();
  engine.consume(makeBatch("two", 9, 2));
  expect(messagesOfType(emitted, "live-engineer-callout").map((message) => message.timelineEpoch)).toEqual([4, 9]);
});

test("ACC pace rejects missing location, non-fresh required values, and invalid player/grid identity", () => {
  const failures: Record<string, ResolvedValue<unknown>>[] = [
    { "race.competitor.track-location": missing("race.competitor.track-location") },
    { "race.competitor.laps-complete": { ...ok("race.competitor.laps-complete", [1, 1]), freshness: "stale" as const } },
    { "identity.player-car-index": ok("identity.player-car-index", 9) },
    { "race.competitor.car-index": ok("race.competitor.car-index", [0, 0]) },
    { "race.competitor.car-index": ok("race.competitor.car-index", [0, Number.NaN]) },
    { "timing.competitor.last-lap-time": ok("timing.competitor.last-lap-time", [88]) },
  ];
  for (const failure of failures) {
    const emitted: unknown[] = [];
    const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
    for (const lap of [1, 2]) {
      const invalid = frame(lap, lap, failure);
      expect(extractLiveEngineerSemanticInput(invalid).pace).toBeNull();
      engine.consume(invalid);
    }
    expect(emitted).toEqual([]);
  }
});

test("ACC source loss drops prior pace facts without a clearance", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  engine.consume(frame(0, 1));
  engine.consume(frame(1, 2));
  const callout = messagesOfType(emitted, "live-engineer-callout")[0]!;
  expect(callout).toMatchObject({ family: "opponent-pace" });
  engine.consume({
    ...frame(2, 2),
    opponentSource: { source: "acc-broadcast", state: "stale", reasonCode: "source-timeout" },
  });
  const candidates: unknown[] = [];
  const recovered = new LiveEngineerVoiceEngine({ emit: () => {}, onCandidate: (candidate) => candidates.push(candidate.renderParameters) });
  recovered.consume(frame(0, 1));
  recovered.consume({ ...frame(1, 1), opponentSource: { source: "acc-broadcast", state: "unavailable", reasonCode: "session-reset" } });
  recovered.consume(frame(2, 2, { "timing.competitor.last-lap-time": ok("timing.competitor.last-lap-time", [90, 100]) }));
  expect(candidates).toEqual([expect.objectContaining({ benchmarkLapTimeMs: 100_000 })]);
});

test("queued opponent pace is revalidated before source-loss dispatch", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  const consume = (semanticFrame: LiveResolvedSemanticFrame) => engine.consume({
    streamId: "stream", sessionId: "1", timelineEpoch: 1, sourceSequence: semanticFrame.sequence,
    sessionTimeMs: semanticFrame.sequence * 1000,
    context: { simulator: "acc", sessionActive: true, formation: false, caution: false, pit: false, spectating: false },
    semanticFrame, events: [],
  });
  consume(frame(0, 1));
  consume(frame(1, 2));
  consume(frame(2, 2, { "race.competitor.connected": missing("race.competitor.connected") }));
  consume(frame(3, 2));
  expect(emitted).toEqual([]);
});

test("ACC spotter clears baselines silently for stale, empty, duplicate, oversized, and misaligned source", () => {
  const poses = (indexes: readonly unknown[], far = false, playerZ = 0) => ({
    "race.competitor.car-index": ok("race.competitor.car-index", indexes),
    "race.competitor.connected": ok("race.competitor.connected", indexes.map(() => true)),
    "race.competitor.pit-status": ok("race.competitor.pit-status", indexes.map(() => "out")),
    "motion.competitor.position-x": ok("motion.competitor.position-x", indexes.map((_, i) => i === 0 ? 0 : 2.2)),
    "motion.competitor.position-z": ok("motion.competitor.position-z", indexes.map((_, i) => i === 0 ? playerZ : far ? 100 : -1)),
    "motion.competitor.speed": ok("motion.competitor.speed", indexes.map(() => 20)),
    "motion.position-x": ok("motion.position-x", 0), "motion.position-z": ok("motion.position-z", 0),
    "motion.speed": ok("motion.speed", 20), "motion.yaw": ok("motion.yaw", 0),
  });
  for (const failure of ["source", "freshness", "empty", "duplicate", "oversized", "misaligned", "missing-player", "non-finite", "disconnected", "removed"] as const) {
    const events: unknown[] = [];
    const engine = new LiveEngineerVoiceEngine({ spotterTiming: { alongsideHoldMs: 0 }, emit: () => {}, onSpotterEvent: (event) => events.push(event) });
    const radar = new ProximityRadar();
    consumeWithRadar(engine, radar, frame(0, 1, poses([0, 1], true, 1)));
    consumeWithRadar(engine, radar, frame(1, 1, poses([0, 1])));
    expect(events).toEqual([expect.objectContaining({ state: "car-right" })]);
    const indexes = failure === "empty" ? [] : failure === "duplicate" ? [0, 0] :
      failure === "oversized" ? Array.from({ length: 65 }, (_, i) => i) :
      failure === "missing-player" ? [5, 7] : failure === "non-finite" ? [0, Number.NaN] : failure === "removed" ? [0] : [0, 1];
    const overrides = poses(indexes, true);
    if (failure === "freshness") overrides["motion.competitor.position-z"].freshness = "stale";
    if (failure === "misaligned") overrides["motion.competitor.position-z"] = ok("motion.competitor.position-z", [0]);
    if (failure === "disconnected") overrides["race.competitor.connected"] = ok("race.competitor.connected", [true, false]);
    const bad: LiveResolvedSemanticFrame = frame(2, 1, overrides);
    consumeWithRadar(engine, radar, failure === "source" ? { ...bad, opponentSource: { source: "acc-broadcast", state: "malformed", reasonCode: "duplicate-car-index" } } : bad);
    consumeWithRadar(engine, radar, frame(3, 1, poses([0, 1], true)));
    expect(events).toEqual([expect.objectContaining({ state: "car-right" })]);
  }
});

test("race-engineer and spotter voice lines carry text", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ spotterTiming: { alongsideHoldMs: 0 }, emit: (message) => emitted.push(message) });
  consumeWithRadar(engine, new ProximityRadar(), frame(0, 1, { "identity.car-left-right": ok("identity.car-left-right", 4) }, "iracing"));
  const spotterLines = messagesOfType(emitted, "live-engineer-voice-line");
  expect(spotterLines).toHaveLength(1);
  expect(spotterLines[0]?.text).toEqual(expect.any(String));
  expect(String(spotterLines[0]?.text ?? "")).not.toBe("");
});

const triggerEvent = (eventKey: string, family: RaceEventV1["family"], sequence: number, ordinal: number, payload: RaceEventV1["payload"] = {}): RaceEventV1 => ({
  eventKey, family,
  eventId: `stream/12/${sequence}/${family}/${eventKey}/${ordinal}`,
  sessionId: "1", timelineEpoch: 12, sourceSequence: sequence, sessionTimeMs: sequence * 1000,
  source: raceEventSource(family), payload, evidenceSemanticIds: [],
});
const consumeEvents = (engine: LiveEngineerVoiceEngine, sequence: number, events: RaceEventV1[], simulator: GameId = "acc", overrides: Record<string, ResolvedValue<unknown>> = {}, radar?: ProximityRadar) => {
  const semanticFrame = frame(sequence, 3, overrides, simulator);
  engine.consume(batchOf(semanticFrame, events, radar?.feed(semanticFrame, semanticFrameTimeMs(semanticFrame)).spotter));
};
const singleEventSegments = (event: () => RaceEventV1): string[] => {
  const emitted: unknown[] = [];
  consumeEvents(new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) }), 7, [event()]);
  return messagesOfType(emitted, "live-engineer-voice-line").flatMap((line) => line.segmentIds as string[]);
};

test("same-frame burst of race-engineer events becomes one voice line in priority order", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  const low = () => triggerEvent("green-flag", "LapCounter", 7, 0, { sessionPhase: "green" });
  const normal = () => triggerEvent("fuel-low", "Fuel", 7, 1);
  const high = () => triggerEvent("fuel-critical", "Fuel", 7, 2);
  consumeEvents(engine, 7, [low(), normal(), high()]);
  const callouts = messagesOfType(emitted, "live-engineer-callout");
  const lines = messagesOfType(emitted, "live-engineer-voice-line");
  expect(callouts).toHaveLength(3);
  expect(callouts.map((callout) => callout.priority)).toEqual(["high", "normal", "low"]);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({ decisionId: callouts[0]?.decisionId, priority: "high" });
  expect(lines[0]?.segmentIds).toEqual([...singleEventSegments(high), ...singleEventSegments(normal), ...singleEventSegments(low)]);
  expect(String(lines[0]?.text ?? "")).not.toBe("");
});

test("single race-engineer event keeps its own text", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  consumeEvents(engine, 7, [triggerEvent("fuel-low", "Fuel", 7, 0)]);
  const callouts = messagesOfType(emitted, "live-engineer-callout");
  const lines = messagesOfType(emitted, "live-engineer-voice-line");
  expect(callouts).toHaveLength(1);
  expect(lines).toHaveLength(1);
  expect(lines[0]?.text).toBe((callouts[0] as { render: { text: string } }).render.text);
});

test("burst beyond queue capacity merges the three highest priorities into one line", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  consumeEvents(engine, 7, [
    triggerEvent("green-flag", "LapCounter", 7, 3, { sessionPhase: "green" }),
    triggerEvent("tyres-hot", "TyreMonitor", 7, 2),
    triggerEvent("fuel-low", "Fuel", 7, 1),
    triggerEvent("fuel-critical", "Fuel", 7, 0),
  ]);
  const callouts = messagesOfType(emitted, "live-engineer-callout");
  expect(callouts).toHaveLength(3);
  expect(callouts.map((callout) => callout.priority)).toEqual(["high", "normal", "normal"]);
  expect(messagesOfType(emitted, "live-engineer-voice-line")).toHaveLength(1);
});

test("cooldown-blocked repeat is excluded from a merged line", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  consumeEvents(engine, 7, [triggerEvent("fuel-low", "Fuel", 7, 0)]);
  emitted.length = 0;
  consumeEvents(engine, 8, [triggerEvent("fuel-low", "Fuel", 8, 0), triggerEvent("green-flag", "LapCounter", 8, 1, { sessionPhase: "green" })]);
  const callouts = messagesOfType(emitted, "live-engineer-callout");
  const lines = messagesOfType(emitted, "live-engineer-voice-line");
  expect(callouts).toHaveLength(1);
  expect(callouts[0]).toMatchObject({ render: { parameters: { eventKey: "green-flag" } } });
  expect(lines).toHaveLength(1);
});

test("flags cleared after a race-start green and green after flags cleared stay silent", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  const segments = () => messagesOfType(emitted, "live-engineer-voice-line").flatMap((line) => line.segmentIds as string[]);
  consumeEvents(engine, 7, [triggerEvent("green-flag", "LapCounter", 7, 0, { sessionPhase: "green" })]);
  consumeEvents(engine, 8, [triggerEvent("flag-change", "FlagsMonitor", 8, 0, { previous: "blue", current: "none" })]);
  consumeEvents(engine, 9, []);
  consumeEvents(engine, 10, [triggerEvent("flag-change", "FlagsMonitor", 10, 0, { previous: "none", current: "yellow" })]);
  consumeEvents(engine, 11, []);
  consumeEvents(engine, 11, []);
  consumeEvents(engine, 12, [triggerEvent("flag-change", "FlagsMonitor", 12, 0, { previous: "yellow", current: "none" })]);
  consumeEvents(engine, 13, []);
  consumeEvents(engine, 13, []);
  consumeEvents(engine, 14, [triggerEvent("flag-change", "FlagsMonitor", 14, 0, { previous: "none", current: "green" })]);
  consumeEvents(engine, 15, []);
  expect(segments()).toEqual(["race-engineer.green-flag", "race-engineer.yellow-flag", "race-engineer.flags-cleared"]);
});

test("a flag change straight after another flag is spoken as a follow-up", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  consumeEvents(engine, 10, [triggerEvent("flag-change", "FlagsMonitor", 10, 0, { previous: "green", current: "white" })]);
  consumeEvents(engine, 11, []);
  consumeEvents(engine, 12, [triggerEvent("flag-change", "FlagsMonitor", 12, 0, { previous: "white", current: "yellow" })]);
  consumeEvents(engine, 13, []);
  consumeEvents(engine, 40, [triggerEvent("flag-change", "FlagsMonitor", 40, 0, { previous: "yellow", current: "blue" })]);
  consumeEvents(engine, 41, []);
  const [white, yellow, blue] = messagesOfType(emitted, "live-engineer-voice-line").map((line) => line.text as string);
  expect(white).not.toStartWith("Now");
  expect(yellow).toStartWith("Now yellow flag");
  expect(blue).toStartWith("Blue flag");
});

test("spotter voice line stays separate from race-engineer burst", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ spotterTiming: { alongsideHoldMs: 0 }, emit: (message) => emitted.push(message) });
  consumeEvents(engine, 7, [triggerEvent("fuel-low", "Fuel", 7, 0)], "iracing", { "identity.car-left-right": ok("identity.car-left-right", 4) }, new ProximityRadar());
  const lines = messagesOfType(emitted, "live-engineer-voice-line");
  expect(lines.map((line) => line.family).sort()).toEqual(["race-engineer", "spotter"]);
  expect(lines.find((line) => line.family === "spotter")?.segmentIds).toEqual(["spotter.car-left", "spotter.car-right"]);
});

describe("gap conversation context follows what was actually spoken", () => {
  const gapEvent = (eventKey: string, subjectId: string, sequence: number) =>
    ({ ...triggerEvent(eventKey, "Timings", sequence, 0, { competitorIndex: 7, gapSeconds: 0.8, closingSPerLap: 0.5 }), subjectId });
  const harness = () => {
    const emitted: unknown[] = [];
    const engine = new LiveEngineerVoiceEngine({ spotterTiming: { alongsideHoldMs: 0 }, emit: (message) => emitted.push(message) });
    const texts = () => messagesOfType(emitted, "live-engineer-voice-line").map((line) => String(line.text));
    const spotter = (sequence: number) => engine.consume(batchOf(frame(sequence, 3, {}, "acc"), [], { kind: "sides", left: ["opp"], right: [], reset: false }));
    return { engine, texts, spotter };
  };

  test("a continuation right after the same car's call keeps the short repeat wording", () => {
    const { engine, texts } = harness();
    consumeEvents(engine, 10, [gapEvent("gap-behind-closing", "behind:7", 10)]);
    consumeEvents(engine, 60, [gapEvent("gap-behind-still-closing", "behind:7", 60)]);
    expect(texts()).toHaveLength(2);
    expect(texts()[1]).toBe("Now eight tenths gap.");
  });

  test("a spotter call in between makes the continuation name the car", () => {
    const { engine, texts, spotter } = harness();
    consumeEvents(engine, 10, [gapEvent("gap-behind-closing", "behind:7", 10)]);
    spotter(30);
    consumeEvents(engine, 60, [gapEvent("gap-behind-still-closing", "behind:7", 60)]);
    expect(texts().at(-1)).toMatch(/car behind/);
    expect(texts().at(-1)).not.toMatch(/\bhe's\b/i);
  });

  test("a call about the other side in between makes the continuation name the car", () => {
    const { engine, texts } = harness();
    consumeEvents(engine, 10, [gapEvent("gap-behind-closing", "behind:7", 10)]);
    consumeEvents(engine, 30, [gapEvent("gap-ahead-closing", "ahead:9", 30)]);
    consumeEvents(engine, 60, [gapEvent("gap-behind-still-closing", "behind:7", 60)]);
    expect(texts().at(-1)).toMatch(/car behind/);
  });

  test("a hazard call in between makes the continuation name the car", () => {
    const { engine, texts } = harness();
    consumeEvents(engine, 10, [gapEvent("gap-behind-closing", "behind:7", 10)]);
    consumeEvents(engine, 30, [{ ...triggerEvent("hazard-stopped-ahead", "Timings", 30, 0, { carCount: 1, distanceM: 200 }), subjectId: "hazard:3" }]);
    consumeEvents(engine, 60, [gapEvent("gap-behind-still-closing", "behind:7", 60)]);
    expect(texts()[1]).toMatch(/^Caution/);
    expect(texts().at(-1)).toMatch(/car behind/);
  });

  test("a hazard is its own line and goes out before anything called with it", () => {
    const { engine, texts } = harness();
    consumeEvents(engine, 10, [
      gapEvent("gap-behind-closing", "behind:7", 10),
      { ...triggerEvent("hazard-slow-ahead", "Timings", 10, 1, { carCount: 1, distanceM: 200 }), subjectId: "hazard:3" },
    ]);
    expect(texts()[0]).toMatch(/^Caution ahead/);
    expect(texts()).toHaveLength(2);
  });

  test("a different car on the same side does not inherit the pronoun", () => {
    const { engine, texts } = harness();
    consumeEvents(engine, 10, [gapEvent("gap-behind-closing", "behind:7", 10)]);
    consumeEvents(engine, 60, [gapEvent("gap-behind-reversed-closing", "behind:8", 60)]);
    expect(texts().at(-1)).toMatch(/car behind/);
  });
});
