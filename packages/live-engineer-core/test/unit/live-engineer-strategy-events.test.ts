import { expect, test } from "bun:test";
import { publish, publishTransient, type PipelineEvent } from "@raceiq/event-pipeline";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import { renderRaceEngineerEvent } from "@raceiq/live-engineer-core/live-engineer-renderer";
import { LiveEngineerVoiceEngine } from "@raceiq/live-engineer-core/live-engineer-voice-engine";
import { strategyEventToRaceEvent, type StrategyEventInput } from "@raceiq/live-engineer-core/race-engineer/strategy-events";
import { raceEventSource, type RaceEventV1 } from "@raceiq/live-engineer-core/race-events/contracts";

const PLAN_CREATED = /^(New plan created|We've built a new plan|New strategy ready)\.$/;
const PLAN_SET = /^(New plan set|Switching to the new plan|New plan is active)\.$/;

const STRATEGY_EVENT_TYPES = [
  "pit-stop", "drive-through", "stop-go", "off-plan", "replacement-plan-created", "replacement-plan-updated",
  "no-feasible-plan", "faster-plan-offered", "faster-plan-withdrawn", "box-suggestion", "plan-adopted",
  "plan-switched", "stop-limit-exceeded", "damage-detected", "damage-measured", "repair-advice",
  "damage-repaired", "conditions-changed", "forecast-changed", "auto-plan-ready", "strategy-pending",
] as const;

const SPOKEN_STRATEGY_LINES: Readonly<Record<string, string>> = {
  "replacement-plan-created": "New plan created.",
  "plan-switched": "New plan set.",
  "plan-adopted": "New plan set.",
  "auto-plan-ready": "We have a strategy now.",
  "strategy-pending": "We'll monitor the car and come up with a strategy.",
};

const strategyEvent = (id: number, eventKey: string = "replacement-plan-created"): StrategyEventInput => ({
  id, sessionId: 7, lap: 12, at: "2026-12-16T10:00:00.000Z", eventKey, severity: "info", payload: { reason: "off-plan", nextStopLap: 20, projectedFinishSeconds: 3600.5 },
});

const ok = (semanticId: string, value: unknown): ResolvedValue<unknown> => ({
  semanticId, value, unit: null, mappingStatus: "direct", state: "ok", confidence: 1, freshness: "fresh",
  confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 },
  provenance: {} as never, schemaVersion: "v7", limitations: [],
});

const frame = (sequence: number, overrides: Record<string, unknown> = {}): LiveResolvedSemanticFrame => {
  const values: Record<string, unknown> = {
    "identity.player-car-index": 0, "timing.lap-number": 3, "race.pit-status": "out", "race.on-pit-road": false,
    "session.session-state": 5, "session.session-type": "race", "race.safety-car-status": false, "race.flag-status": "green", "session.session-flags": 0,
    ...overrides,
  };
  const ids = Object.keys(values);
  return { simulator: "acc", sessionId: 1, streamId: "stream", sequence, observedAt: { domain: "session" as const, milliseconds: sequence * 1000 }, ids, values: ids.map((id) => ok(id, values[id])) } as unknown as LiveResolvedSemanticFrame;
};

const callouts = (messages: readonly unknown[]) => messages.filter((m): m is { type: string; render: { text: string; textKey: string }; family: string } => (m as { type?: string }).type === "live-engineer-callout");
const voiceLines = (messages: readonly unknown[]) => messages.filter((m) => (m as { type?: string }).type === "live-engineer-voice-line");

test("V3: mapper emits a Strategy-family trigger for every strategy event type", () => {
  for (const eventKey of STRATEGY_EVENT_TYPES) {
    const trigger = strategyEventToRaceEvent(strategyEvent(5, eventKey));
    expect(trigger).toMatchObject({ family: "Strategy", eventKey, eventId: "strategy/7/5", payload: { reason: "off-plan", nextStopLap: 20, projectedFinishSeconds: 3600.5 } });
  }
});

test("V3: renderer is silent for every strategy event type without a line", () => {
  for (const eventKey of STRATEGY_EVENT_TYPES) {
    const trigger = strategyEventToRaceEvent(strategyEvent(1, eventKey))!;
    const rendered = renderRaceEngineerEvent(trigger, { voiceMode: "automatic" });
    const text = SPOKEN_STRATEGY_LINES[eventKey];
    if (text) {
      expect(rendered).toMatchObject({ text, segmentIds: [`race-engineer.${eventKey === "plan-adopted" ? "plan-switched" : eventKey}`] });
    } else {
      expect(rendered).toBeNull();
    }
  }
});

test("C24: consume produces exactly one callout with text 'New plan created.' and one voice line", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  engine.consume(frame(10));
  engine.consumeStrategyEvents([strategyEvent(1)]);
  expect(callouts(emitted)).toHaveLength(1);
  expect(callouts(emitted)[0]).toMatchObject({ family: "race-engineer", render: { textKey: "replacement-plan-created" } });
  expect(callouts(emitted)[0]!.render.text).toMatch(PLAN_CREATED);
  expect(voiceLines(emitted)).toHaveLength(1);
});

test("C24: events are de-duplicated by stored event id", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  engine.consume(frame(10));
  engine.consumeStrategyEvents([strategyEvent(1), strategyEvent(1)]);
  engine.consumeStrategyEvents([strategyEvent(1)]);
  expect(callouts(emitted)).toHaveLength(1);
  engine.consumeStrategyEvents([strategyEvent(2)]);
  expect(callouts(emitted)).toHaveLength(2);
});

test("C24: events without a line produce no callout", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  engine.consume(frame(10));
  engine.consumeStrategyEvents(STRATEGY_EVENT_TYPES.filter((key) => !SPOKEN_STRATEGY_LINES[key]).map((key, index) => strategyEvent(100 + index, key)));
  expect(emitted).toHaveLength(0);
});

test("C24: events before any telemetry frame are dropped without error", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  engine.consumeStrategyEvents([strategyEvent(1)]);
  expect(emitted).toHaveLength(0);
});

test("C25/V4: replacement-plan-created plays at once while in the pit lane", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  engine.consume(frame(10, { "race.pit-status": "in-pit", "race.on-pit-road": true }));
  engine.consumeStrategyEvents([strategyEvent(1)]);
  expect(callouts(emitted)).toHaveLength(1);
  expect(callouts(emitted)[0]!.render.text).toMatch(PLAN_CREATED);
  expect(voiceLines(emitted)).toHaveLength(1);
});

test("plan callouts read out the stops left and the next box lap", () => {
  const render = (eventKey: string, payload: StrategyEventInput["payload"]) =>
    renderRaceEngineerEvent(strategyEventToRaceEvent({ ...strategyEvent(1, eventKey), payload })!)?.text;
  expect(render("replacement-plan-created", { nextStopLap: 20, remainingStops: 2 })).toBe("New plan created. Two stops, box on lap twenty.");
  expect(render("plan-adopted", { nextStopLap: 31, remainingStops: 1 })).toBe("New plan set. One stop, box on lap thirty-one.");
  expect(render("auto-plan-ready", { nextStopLap: null, remainingStops: 0 })).toBe("We have a strategy now. No more stops, run to the finish.");
  expect(render("plan-switched", { remainingStops: 1 })).toBe("New plan set. One stop.");
});

test("setting a new plan and adopting a recalculated plan are each called out", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  engine.consume(frame(10));
  engine.consumeStrategyEvents([strategyEvent(1, "plan-switched")]);
  engine.consumeStrategyEvents([strategyEvent(2, "plan-adopted")]);
  engine.consumeStrategyEvents([strategyEvent(3, "plan-switched")]);
  expect(callouts(emitted).map((callout) => callout.render.textKey)).toEqual(["plan-switched", "plan-adopted", "plan-switched"]);
  for (const callout of callouts(emitted)) expect(callout.render.text).toMatch(PLAN_SET);
  expect(voiceLines(emitted)).toHaveLength(3);
});

test("C25: back-to-back plan events each play (no cooldown suppression)", () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  engine.consume(frame(10));
  engine.consumeStrategyEvents([strategyEvent(1)]);
  engine.consumeStrategyEvents([strategyEvent(2)]);
  expect(callouts(emitted)).toHaveLength(2);
});

const strategyPipelineEvent = (id: number): PipelineEvent => ({
  id: String(id), source: "race-strategy", type: "replacement-plan-created", durable: true, sessionId: 7, lap: 12, createdAt: "2026-12-16T10:00:00.000Z",
  payload: { ...strategyEvent(id), id: 999 },
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const triggerBatch = (sequence: number, events: unknown[] = []) => ({
  streamId: "stream", sessionId: "1", timelineEpoch: 0, sourceSequence: sequence, sessionTimeMs: sequence * 1000,
  context: {} as never, events, semanticFrame: frame(sequence),
});

test("pipeline: race-event batch is consumed once by the attached engine, none after detach", async () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  engine.attachEventPipeline();
  const trigger = { eventKey: "fuel-low", family: "Fuel", eventId: "stream/0/10/Fuel/fuel-low/0", sessionId: "1", timelineEpoch: 0, sourceSequence: 10, sessionTimeMs: 10_000, source: raceEventSource("Fuel"), payload: { previous: 30, current: 18, lapsRemaining: 2 }, evidenceSemanticIds: [] } as never as RaceEventV1;
  publishTransient("race-events", "batch", triggerBatch(10, [trigger]));
  await settle();
  expect(callouts(emitted)).toHaveLength(1);
  engine.detachEventPipeline();
  publishTransient("race-events", "batch", triggerBatch(11, [{ ...trigger, eventId: "stream/0/11/Fuel/fuel-low/0" }]));
  await settle();
  expect(callouts(emitted)).toHaveLength(1);
});

test("pipeline: durable strategy event yields one 'New plan created.' callout, duplicates ignored", async () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  engine.attachEventPipeline();
  engine.consume(frame(10));
  publish(strategyPipelineEvent(1));
  publish(strategyPipelineEvent(1));
  await settle();
  engine.detachEventPipeline();
  expect(callouts(emitted)).toHaveLength(1);
  expect(callouts(emitted)[0]!.render.text).toMatch(PLAN_CREATED);
  expect(voiceLines(emitted)).toHaveLength(1);
  publish(strategyPipelineEvent(2));
  await settle();
  expect(callouts(emitted)).toHaveLength(1);
});

test("pipeline: disabled engine ignores strategy events and batches", async () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message), isEnabled: () => false });
  engine.attachEventPipeline();
  engine.consume(frame(10));
  publish(strategyPipelineEvent(3));
  await settle();
  engine.detachEventPipeline();
  expect(emitted).toHaveLength(0);
});

test("pipeline: transient strategy-source events are not consumed", async () => {
  const emitted: unknown[] = [];
  const engine = new LiveEngineerVoiceEngine({ emit: (message) => emitted.push(message) });
  engine.attachEventPipeline();
  engine.consume(frame(10));
  publish({ ...strategyPipelineEvent(4), durable: false });
  await settle();
  engine.detachEventPipeline();
  expect(emitted).toHaveLength(0);
});
