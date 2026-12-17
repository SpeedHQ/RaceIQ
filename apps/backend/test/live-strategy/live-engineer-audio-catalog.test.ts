import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as renderer from "@raceiq/live-engineer-core/live-engineer-renderer";
import { renderLapTime, renderOpponentLapPace, renderOpponentPace, renderSpotter } from "@raceiq/live-engineer-core/live-engineer-renderer";
import { SPOTTER_STATES } from "@raceiq/live-engineer-core/contracts/spotter-contracts";
import { raceEngineerSource } from "@raceiq/live-engineer-core/race-engineer-triggers/contracts";
import damageCallouts from "@raceiq/live-engineer-core/contracts/damage-callouts.json";

type Manifest = {
  clips: Array<{ segmentId: string; path: string; spokenText: string }>;
  fullLines: Array<{ lineId: string; path: string; spokenText: string }>;
};

const manifest = JSON.parse(readFileSync("packages/live-engineer/assets/qwen-v3/manifest.json", "utf8")) as Manifest;
const available = new Set(manifest.clips.map((clip) => clip.segmentId));
const rendererSegmentIds = new Set<string>();

function expectRenderedClipsReady(label: string, segmentIds: readonly string[]): void {
  for (const segmentId of segmentIds) rendererSegmentIds.add(segmentId);
  expect(segmentIds.filter((id) => !available.has(id)), label).toEqual([]);
}

test("all live engineer renderer combinations resolve to rendered Qwen clips", () => {
  for (const scope of ["class", "overall"] as const) {
    for (const relation of ["fastest-in-class", "setting-race-pace", "within-class-pace", "off-class-pace", "outlier-lap"] as const) {
      expectRenderedClipsReady(`${relation}/${scope}`, renderOpponentPace({ relation, scope, playerLapNumber: 3, playerLapTimeMs: 92_417, benchmarkLapTimeMs: 91_183, deltaMs: 1234, benchmarkKind: "session-best" }, { voiceMode: "exact-response" }).segmentIds);
    }
  }
  expectRenderedClipsReady("opponent-lap-pace", renderOpponentLapPace({ relation: "within-class-pace", scope: "class", playerLapNumber: 3, playerLapTimeMs: 92_417, benchmarkLapTimeMs: 91_183, deltaMs: 1234, benchmarkKind: "session-best" }, { voiceMode: "exact-response" }).segmentIds);

  for (const deltaMs of [0, 100, 900, 1_000, 9_990, 99_990, 100_000, 999_000]) {
    expectRenderedClipsReady(`number/${deltaMs}`, renderOpponentPace({ relation: "within-class-pace", scope: "class", playerLapNumber: 3, playerLapTimeMs: 92_417, benchmarkLapTimeMs: 91_183, deltaMs, benchmarkKind: "session-best" }, { voiceMode: "automatic" }).segmentIds);
  }

  for (const lapTimeMs of [1, 59_001, 60_000, 1_032_417, 10 * 60_000 + 59_999]) {
    expectRenderedClipsReady(`lap/${lapTimeMs}`, renderLapTime(lapTimeMs).segmentIds);
  }

  for (const state of SPOTTER_STATES) {
    expectRenderedClipsReady(`spotter/${state}`, renderSpotter(state).segmentIds);
  }
});


test("every reachable Race Engineer event renders deterministic packaged speech", () => {
  const renderRaceEngineerEvent = (renderer as typeof renderer & {
    renderRaceEngineerEvent?: (event: unknown, options?: { voiceMode?: string }) => { text: string; segmentIds: readonly string[]; voiceMode: string };
  }).renderRaceEngineerEvent;
  expect(typeof renderRaceEngineerEvent).toBe("function");
  if (!renderRaceEngineerEvent) return;
  const events = [
    ["position-changed", { position: 2, previousPosition: 3 }], ["pre-lights", { sessionPhase: "formation" }],
    ["green-flag", { sessionPhase: "green" }], ["final-lap", { lap: 5, totalLaps: 5 }],
    ["lap-completed", { lapNumber: 4, lapTimeMs: 92_417 }],
    ["opponent-lap-completed", { competitorId: "car-12", lapTimeMs: 91_183 }],
    ["multiclass-traffic", { competitorId: "car-12", class: "GT3", relativeDistance: 0.2 }],
    ["penalty-issued", { penalty: "drive-through" }], ["pit-exit", { pitLane: false }],
    ["fuel-low", { fuelPercent: 12 }], ["fuel-critical", { fuelPercent: 4 }], ["flag-change", { current: "black" }], ["flag-change", { current: "blue" }], ["flag-change", { current: "yellow" }], ["flag-change", { current: "red" }], ["flag-change", { current: "white" }], ["flag-change", { current: "checkered" }], ["flag-change", { current: "penalty" }], ["flag-change", { current: "none" }],
    ["tyres-cold", { tyreTemperatureC: 62 }], ["tyres-hot", { tyreTemperatureC: 103 }], ["tyres-cooking", { tyreTemperatureC: 118 }],
    ["water-temperature-hot", { waterTemperatureC: 108 }], ["water-temperature-clear", { waterTemperatureC: 94 }],
    ["damage-reported", { component: "front-left-wing", level: 2, value: 45 }],
  ] as const;
  for (const [eventKey, payload] of events) {
    const rendered = renderRaceEngineerEvent({ eventKey, family: "Fuel", severity: "info", triggerId: `test/${eventKey}`, sessionId: "test-session", timelineEpoch: 1, sourceSequence: 1, sessionTimeMs: 120_000, source: raceEngineerSource("Fuel"), payload }, { voiceMode: "automatic" });
    const renderedAgain = renderRaceEngineerEvent({ eventKey, family: "Fuel", severity: "info", triggerId: `test/${eventKey}`, sessionId: "test-session", timelineEpoch: 1, sourceSequence: 1, sessionTimeMs: 120_000, source: raceEngineerSource("Fuel"), payload }, { voiceMode: "automatic" });
    expect(renderedAgain).toEqual(rendered);
    expect(rendered.text, eventKey).not.toBe("");
    expect(rendered.segmentIds.length, eventKey).toBeGreaterThan(0);
    const expectedFlag = "current" in payload ? String(payload.current) : "";
    const expectedSegmentId = eventKey === "flag-change" ? expectedFlag === "none" ? "race-engineer.flags-cleared" : `race-engineer.${expectedFlag}-flag` : eventKey === "damage-reported" ? "race-engineer.damage-heavy-front-left-wing" : eventKey === "lap-completed" ? "lap.lead.your-lap-was" : `race-engineer.${eventKey}`;
    expect(rendered.segmentIds.some((id) => id === expectedSegmentId), eventKey).toBe(true);
    expect(rendered.voiceMode, eventKey).toBe("automatic");
    expectRenderedClipsReady(eventKey, rendered.segmentIds);
  }
});

test("component damage captions match every synthesized normal and heavy clip", () => {
  for (const signal of damageCallouts) {
    for (const level of signal.heavyText ? [1, 2] : [1]) {
      const rendered = renderer.renderRaceEngineerEvent({
        eventKey: "damage-reported", family: "DamageReporting", severity: "warning",
        triggerId: "test/damage", sessionId: "test-session", timelineEpoch: 1,
        sourceSequence: 1, sessionTimeMs: 120_000,
        source: raceEngineerSource("DamageReporting"),
        evidenceSemanticIds: [], payload: { component: signal.component, level },
      });
      const clip = manifest.clips.find((entry) => entry.segmentId === rendered?.segmentIds[0]);
      expect(clip, `${signal.component}/${level}`).toBeDefined();
      expect(rendered?.text, `${signal.component}/${level}`).toBe(clip?.spokenText);
    }
  }
});

test("every catalog audio entry has a packaged file", () => {
  for (const clip of [...manifest.clips, ...manifest.fullLines]) {
    expect(Bun.file(`packages/live-engineer/assets/qwen-v3/${clip.path}`).size, "segmentId" in clip ? clip.segmentId : clip.lineId).toBeGreaterThan(0);
  }
  for (const segmentId of rendererSegmentIds) {
    const clip = manifest.clips.find((entry) => entry.segmentId === segmentId);
    expect(clip, segmentId).toBeDefined();
    if (clip) expect(Bun.file(`packages/live-engineer/assets/qwen-v3/${clip.path}`).size, segmentId).toBeGreaterThan(0);
  }
});
