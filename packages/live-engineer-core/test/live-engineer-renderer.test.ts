import { expect, test } from "bun:test";
import { composeRadioMessage, renderRaceEngineerEvent, renderLapTime, renderOpponentLapPace, renderOpponentPace, renderOpponentPaceText, renderPreviewLine, renderSpotter } from "@raceiq/live-engineer-core/live-engineer-renderer";
import { raceEngineerSource, type RaceEngineerTriggerEventV1 } from "@raceiq/live-engineer-core/race-engineer-triggers/contracts";

test("renders compound v3 pace and lap recipes", () => {
  const base = { relation: "within-class-pace" as const, scope: "class" as const, playerLapNumber: 1, playerLapTimeMs: 60_400, benchmarkLapTimeMs: 60_000, deltaMs: 400, benchmarkKind: "session-best" as const };
  expect(renderOpponentPaceText(base)).toBe("You're four tenths from class pace.");
  expect(renderOpponentPace(base).segmentIds).toEqual(["pace.lead.you-are", "number.tenth.4", "pace.tail.seconds-from-class"]);
  expect(renderOpponentPaceText({ ...base, relation: "off-class-pace", scope: "overall", deltaMs: 900 })).toBe("Your lap was nine tenths off overall pace.");
  expect(renderOpponentPace({ ...base, relation: "off-class-pace", scope: "overall", deltaMs: 900 }).segmentIds).toEqual(["lap.lead.your-lap-was", "number.tenth.9", "pace.tail.seconds-off-overall"]);
  expect(renderOpponentPace({ ...base, relation: "off-class-pace", scope: "overall", deltaMs: 900 }, { continuation: true }).segmentIds).toEqual(["number.tenth.9", "pace.tail.seconds-off-overall"]);
  expect(renderOpponentPaceText({ ...base, relation: "fastest-in-class", scope: "overall", deltaMs: -100 })).toBe("Fastest overall.");
  expect(renderOpponentPace({ ...base, deltaMs: 1000 }, { voiceMode: "exact-response" }).segmentIds).toEqual(["pace.lead.you-are", "number.integer.1", "pace.tail.second-from-class"]);
  expect(renderOpponentLapPace({ ...base, deltaMs: 0 })).toMatchObject({ text: "Same pace as the opponent last lap.", segmentIds: ["opponent-lap.same-pace"] });
  expect(renderLapTime(92_417)).toMatchObject({ text: "Lap time, one thirty-two point four.", segmentIds: ["lap.lead.your-lap-was", "lap.body.1-32", "lap.tenth.4"] });
  expect(renderLapTime(59_950)).toMatchObject({ text: "Lap time, one minute flat.", segmentIds: ["lap.lead.your-lap-was", "lap.body.1-00", "lap.tail.flat"] });
  expect(renderLapTime(0).segmentIds).toEqual([]);
  expect(renderRaceEngineerEvent({
    eventKey: "lap-completed",
    family: "LapTimes",
    severity: "info",
    triggerId: "test/lap-completed",
    sessionId: "test",
    timelineEpoch: 1,
    sourceSequence: 2,
    sessionTimeMs: 92_417,
    source: raceEngineerSource("LapTimes"),
    payload: { lap: 2, time: 92.417 },
    evidenceSemanticIds: [],
  })).toMatchObject({
    text: "Lap time, one thirty-two point four.",
    segmentIds: ["lap.lead.your-lap-was", "lap.body.1-32", "lap.tenth.4"],
  });
});

test("personal bests always get encouragement; faster laps vary its placement", () => {
  const lapEvent = (improvement?: string, seed = "s") => renderRaceEngineerEvent({
    eventKey: "lap-completed",
    family: "LapTimes",
    severity: "info",
    triggerId: "test/lap-completed",
    sessionId: "test",
    timelineEpoch: 1,
    sourceSequence: 2,
    sessionTimeMs: 92_417,
    source: raceEngineerSource("LapTimes"),
    payload: improvement ? { lap: 2, time: 92.417, improvement } : { lap: 2, time: 92.417 },
    evidenceSemanticIds: [],
  }, { seed })!.text;
  const seeds = Array.from({ length: 40 }, (_, index) => `s${index}`);
  for (const seed of seeds) {
    const plain = lapEvent(undefined, seed);
    expect(lapEvent("personal-best", seed)).toMatch(/^(Personal best!|New best lap, great driving!|Brilliant, fastest yet!) /);
    expect(lapEvent("personal-best", seed).endsWith(plain)).toBe(true);
  }
  const placements = new Set(seeds.map((seed) => {
    const plain = lapEvent(undefined, seed);
    const faster = lapEvent("faster", seed);
    if (faster === plain) return "none";
    if (faster.endsWith(` ${plain}`) && /^(Nice, that's quicker\.|Good, faster lap\.|Keep pushing, that's quicker\.) /.test(faster)) return "prefix";
    if (faster.startsWith(`${plain} `) && /(That's quicker\.|Good work, keep pushing\.|Better, keep it coming\.)$/.test(faster)) return "suffix";
    return "unexpected";
  }));
  expect([...placements].sort()).toEqual(["none", "prefix", "suffix"]);
});

test("does not voice pit entry or pit exit", () => {
  for (const eventKey of ["pit-entry", "pit-exit"]) {
    expect(renderRaceEngineerEvent({
      eventKey,
      family: "PitStops",
      severity: "info",
      triggerId: `test/${eventKey}`,
      sessionId: "test",
      timelineEpoch: 1,
      sourceSequence: 1,
      sessionTimeMs: 10_000,
      source: raceEngineerSource("PitStops"),
      payload: { status: eventKey === "pit-entry" ? "in-pit" : "out-of-pit" },
      evidenceSemanticIds: [],
    })).toBeNull();
  }
});

test("skips green and clear when one follows the other but announces them after other flags", () => {
  const flagChange = (previous: string, current = "none") => renderRaceEngineerEvent({
    eventKey: "flag-change",
    family: "FlagsMonitor",
    severity: "warning",
    triggerId: "test/flag-change",
    sessionId: "test-session",
    timelineEpoch: 1,
    sourceSequence: 1,
    sessionTimeMs: 10_000,
    source: raceEngineerSource("FlagsMonitor"),
    payload: { previous, current },
    evidenceSemanticIds: [],
  });
  expect(flagChange("green")).toBeNull();
  expect(flagChange("yellow")?.segmentIds).toEqual(["race-engineer.flags-cleared"]);
  expect(flagChange("none", "green")).toBeNull();
  expect(flagChange("yellow", "green")?.segmentIds).toEqual(["race-engineer.green-flag"]);
});

test("preserves fixed developer preview lines", () => {
  expect(renderPreviewLine("tires-cold")).toEqual({ lineId: "tires-cold", text: "Tires are cold. Be careful." });
  expect(renderPreviewLine("tires-optimal")).toEqual({ lineId: "tires-optimal", text: "Tires are optimal." });
  expect(renderPreviewLine("pit-this-lap")).toEqual({ lineId: "pit-this-lap", text: "Pit this lap." });
  expect(renderPreviewLine("pit-pit-pit")).toEqual({ lineId: "pit-pit-pit", text: "Pit pit pit." });
});

const eventOf = (eventKey: string, payload: RaceEngineerTriggerEventV1["payload"] = {}): RaceEngineerTriggerEventV1 => ({
  eventKey, family: "Fuel", severity: "info" as const, triggerId: `test/${eventKey}`, sessionId: "test", timelineEpoch: 1,
  sourceSequence: 1, sessionTimeMs: 10_000, source: raceEngineerSource("Fuel"), payload, evidenceSemanticIds: [],
});
const texts = (eventKey: string, payload: Record<string, string | number | boolean | null>, seeds = 40) =>
  new Set(Array.from({ length: seeds }, (_, index) => renderRaceEngineerEvent(eventOf(eventKey, payload), { seed: `decision-${index}` })?.text));

test("variant choice is deterministic per seed and varies across seeds", () => {
  const first = renderRaceEngineerEvent(eventOf("tyres-hot"), { seed: "decision-7" });
  expect(renderRaceEngineerEvent(eventOf("tyres-hot"), { seed: "decision-7" })).toEqual(first);
  expect(renderRaceEngineerEvent(eventOf("tyres-hot"))?.text).toBe("Tires are hot.");
  expect(texts("tyres-hot", {}).size).toBeGreaterThan(1);
  expect(texts("tyres-hot", {}).size).toBeLessThanOrEqual(3);
});

test("spotter renders one fixed phrase per state", () => {
  expect(Object.fromEntries((["clear", "car-left", "car-right", "still-there", "three-wide-left", "three-wide-right", "clear-left", "clear-right"] as const).map((state) => [state, renderSpotter(state).text]))).toEqual({
    clear: "Clear.",
    "car-left": "Car left.",
    "car-right": "Car right.",
    "still-there": "Still there.",
    "three-wide-left": "Three wide, left.",
    "three-wide-right": "Three wide, right.",
    "clear-left": "Clear left.",
    "clear-right": "Clear right.",
  });
});

test("variants never change segment identity or textKey", () => {
  for (let index = 0; index < 12; index += 1) {
    const rendered = renderRaceEngineerEvent(eventOf("fuel-low", { remainingLaps: 3.4 }), { seed: `d${index}` });
    expect(rendered).toMatchObject({ textKey: "live_engineer_fuel-low", segmentIds: ["race-engineer.fuel-low"] });
    expect(renderSpotter("car-right").segmentIds).toEqual(["spotter.car-right"]);
  }
  expect(renderSpotter("clear").segmentIds).toEqual([]);
});

test("position change uses payload when present and falls back otherwise", () => {
  expect(renderRaceEngineerEvent(eventOf("position-changed", { position: 5, previous: 7 }))?.text).toBe("Gained two places, P five. Great work, now build a gap.");
  expect(renderRaceEngineerEvent(eventOf("position-changed", { position: 5, previous: 6 }))?.text).toBe("Nice pass, P five. Now try to gap him.");
  expect(renderRaceEngineerEvent(eventOf("position-changed", { position: 6, previous: 5 }))?.text).toBe("Lost a place, P six.");
  expect(renderRaceEngineerEvent(eventOf("position-changed", { position: 5 }))?.text).toBe("P five.");
  expect(renderRaceEngineerEvent(eventOf("position-changed", { position: Number.NaN }))?.text).toBe("Position changed.");
  expect(renderRaceEngineerEvent(eventOf("position-changed"))?.segmentIds).toEqual(["race-engineer.position-changed"]);
});

test("fuel, final lap, race time and gap lines use payload numbers and never invent them", () => {
  expect(renderRaceEngineerEvent(eventOf("fuel-low", { remainingLaps: 3.4 }))?.text).toBe("Fuel is low, about three laps left.");
  expect(renderRaceEngineerEvent(eventOf("fuel-low", { remainingLaps: 0.6 }))?.text).toBe("Fuel is low, less than a lap left.");
  expect(renderRaceEngineerEvent(eventOf("fuel-low", { remainingLaps: Number.NaN }))?.text).toBe("Fuel is low.");
  expect(renderRaceEngineerEvent(eventOf("fuel-low"))?.text).toBe("Fuel is low.");
  for (const text of texts("fuel-critical", { remainingLaps: 2.2 })) expect(text).toMatch(/^Fuel (is )?critical/);
  expect(renderRaceEngineerEvent(eventOf("final-lap", { lap: 5, totalLaps: 5 }), { seed: "x" })?.text).toMatch(/last lap|final lap/i);
  expect(renderRaceEngineerEvent(eventOf("race-time-remaining", { minutesRemaining: 10 }))?.text).toBe("Ten minutes remaining.");
  expect(renderRaceEngineerEvent(eventOf("race-time-remaining", { minutesRemaining: 1 }))?.text).toBe("One minute remaining.");
  expect(renderRaceEngineerEvent(eventOf("race-time-remaining", { minutesRemaining: 7 }))).toBeNull();
  expect(renderRaceEngineerEvent(eventOf("gap-ahead-closing", { gapSeconds: 0.8 }))?.text).toBe("You're closing on the car ahead, eight tenths gap.");
  expect(renderRaceEngineerEvent(eventOf("gap-ahead-closing"))?.text).toBe("You're closing the gap to the car ahead.");
});

test("critical flags keep unambiguous wording for every seed", () => {
  for (const current of ["black", "red", "orange"]) {
    expect(texts("flag-change", { current }).size).toBe(1);
  }
  expect([...texts("flag-change", { current: "black" })][0]).toMatch(/^Black flag/);
  expect([...texts("flag-change", { current: "orange" })][0]).toMatch(/^Mechanical flag/);
  expect([...texts("fuel-critical", {})].every((text) => /^Fuel (is )?critical/.test(text ?? ""))).toBe(true);
});

test("damage wording escalates with each stage and reassures on light bodywork", () => {
  const stage = (component: string, level: number) => [...texts("damage-reported", { component, level })];
  for (const level of [1, 2, 3]) expect(stage("front-left-wing", level).every((text) => (text ?? "").includes("left side of the front wing"))).toBe(true);
  expect(stage("front-left-wing", 1).some((text) => /[Bb]ox|[Pp]it|repair/.test(text ?? ""))).toBe(false);
  expect(stage("front-left-wing", 3).every((text) => /[Bb]ox|[Pp]it|repair|fix/.test(text ?? ""))).toBe(true);
  for (const level of [1, 2, 3]) expect(texts("damage-reported", { component: "front-left-wing", level }, 400).size).toBe(10);
  expect(texts("damage-reported", { component: "left-bodywork", level: 1 }, 400).size).toBe(10);
  expect(renderRaceEngineerEvent(eventOf("damage-reported", { component: "left-bodywork", level: 1 }))?.text).toBe("You've got some dents on the left, we should be fine to continue.");
  expect(renderRaceEngineerEvent(eventOf("damage-reported", { component: "left-bodywork", level: 2 }))).toBeNull();
  expect(renderRaceEngineerEvent(eventOf("damage-reported", { component: "front-left-wing", level: 3 }))?.segmentIds).toEqual(["race-engineer.damage-severe-front-left-wing"]);
});

test("events that return null stay silent regardless of seed", () => {
  expect(renderRaceEngineerEvent(eventOf("pit-entry"), { seed: "x" })).toBeNull();
  expect(renderRaceEngineerEvent(eventOf("pit-exit"), { seed: "x" })).toBeNull();
  expect(renderRaceEngineerEvent(eventOf("unknown-event"), { seed: "x" })).toBeNull();
});

test("lap times are spoken the way engineers say them", () => {
  const spoken = (ms: number) => renderLapTime(ms).text;
  expect(spoken(92_417)).toBe("Lap time, one thirty-two point four.");
  expect(spoken(92_000)).toBe("Lap time, one thirty-two flat.");
  expect(spoken(58_900)).toBe("Lap time, fifty-eight point nine.");
  expect(spoken(65_200)).toBe("Lap time, one oh five point two.");
  expect(spoken(60_400)).toBe("Lap time, one minute point four.");
  expect(spoken(600_400)).toBe("Lap time, ten minutes point four.");
  expect(spoken(59_950)).toBe("Lap time, one minute flat.");
  expect(spoken(120_000)).toBe("Lap time, two minutes flat.");
  expect(spoken(10 * 60_000 + 32_400)).toBe("Lap time, ten minutes thirty-two point four.");
  expect(spoken(10 * 60_000 + 5_200)).toBe("Lap time, ten minutes oh five point two.");
  expect(renderLapTime(92_417, "seed-b").text).toBe(renderLapTime(92_417, { seed: "seed-b" }).text);
  expect(new Set(Array.from({ length: 30 }, (_, index) => renderLapTime(92_417, `s${index}`).text)).size).toBeGreaterThan(1);
});

test("sub-second and multi-second deltas are spoken naturally", () => {
  const base = { relation: "within-class-pace" as const, scope: "class" as const, playerLapNumber: 1, playerLapTimeMs: 60_000, benchmarkLapTimeMs: 60_000, benchmarkKind: "session-best" as const };
  const spoken = (deltaMs: number) => renderOpponentPaceText({ ...base, deltaMs });
  expect(spoken(49)).toBe("You're under a tenth from class pace.");
  expect(spoken(50)).toBe("You're a tenth from class pace.");
  expect(spoken(300)).toBe("You're three tenths from class pace.");
  expect(spoken(500)).toBe("You're half a second from class pace.");
  expect(spoken(950)).toBe("You're a second from class pace.");
  expect(spoken(1000)).toBe("You're a second from class pace.");
  expect(spoken(1200)).toBe("You're one point two seconds from class pace.");
  expect(spoken(2000)).toBe("You're two seconds from class pace.");
  expect(renderOpponentLapPace({ ...base, deltaMs: 300 }).text).toBe("Opponent was three tenths faster last lap.");
  expect(renderOpponentLapPace({ ...base, deltaMs: -1200 }).text).toBe("You were one point two seconds faster last lap.");
  expect(renderOpponentPace({ ...base, deltaMs: 1000 }).segmentIds).toEqual(["pace.lead.you-are", "number.integer.1", "pace.tail.second-from-class"]);
});

test("composeRadioMessage joins parts deterministically and preserves identity", () => {
  const lap = renderLapTime(92_417, "a");
  const pace = renderOpponentPace({ relation: "within-class-pace", scope: "class", playerLapNumber: 1, playerLapTimeMs: 60_200, benchmarkLapTimeMs: 60_000, deltaMs: 200, benchmarkKind: "session-best" }, { seed: "a" });
  const flag = renderRaceEngineerEvent(eventOf("tyres-hot"))!;
  expect(composeRadioMessage([lap], "a")).toBe(lap);
  expect(composeRadioMessage([], "a").text).toBe("");
  const two = composeRadioMessage([lap, pace], "a");
  expect(two.segmentIds).toEqual([...lap.segmentIds, ...pace.segmentIds]);
  expect(two.textKey).toBe(lap.textKey);
  expect(composeRadioMessage([lap, pace], "a")).toEqual(two);
  expect(composeRadioMessage([lap, pace])).toMatchObject({ text: `${lap.text} ${pace.text}` });
  const joined = new Set(Array.from({ length: 30 }, (_, index) => composeRadioMessage([lap, pace], `s${index}`).text));
  expect(joined.size).toBeGreaterThan(1);
  for (const text of joined) expect(text.toLowerCase()).toContain("two tenths");
  const three = composeRadioMessage([lap, pace, flag], "b");
  expect(three.segmentIds).toEqual([...lap.segmentIds, ...pace.segmentIds, ...flag.segmentIds]);
  expect(three.text.startsWith(lap.text.replace(/\.$/, ""))).toBe(true);
});

test("conversation-context gap keys render pronoun lines, explicit lines when context-free, and battle-ahead", () => {
  const keys = ["gap-ahead-still-closing", "gap-ahead-still-growing", "gap-behind-still-closing", "gap-behind-still-growing", "gap-ahead-reversed-closing", "gap-ahead-reversed-growing", "gap-behind-reversed-closing", "gap-behind-reversed-growing"];
  for (const key of keys) {
    for (const payload of [{ gapSeconds: 0.8 }, {}] as Record<string, number>[]) {
      const linked = renderRaceEngineerEvent(eventOf(key, payload), { seed: key });
      const explicit = renderRaceEngineerEvent(eventOf(key, payload), { seed: key, contextFree: true });
      expect(linked?.segmentIds).toEqual([`race-engineer.${key}`]);
      expect(explicit?.segmentIds).toEqual([`race-engineer.${key}-explicit`]);
      expect(linked?.text).toMatch(/\b(him|he|he's|you|you're)\b/i);
      expect(explicit?.text).toMatch(/car (ahead|behind)/);
      expect(explicit?.text).not.toMatch(/\b(him|he's)\b/i);
    }
  }
  expect(renderRaceEngineerEvent(eventOf("gap-behind-still-closing", { gapSeconds: 0.8 }), { contextFree: true })?.text).toBe("The car behind is still closing, eight tenths gap.");
  expect(renderRaceEngineerEvent(eventOf("gap-ahead-closing", { gapSeconds: 0.8 }), { contextFree: true })?.text).toBe("You're closing on the car ahead, eight tenths gap.");
  expect(renderRaceEngineerEvent(eventOf("battle-ahead", { carCount: 2, gapSeconds: 2 }))?.text).toBe("The two cars ahead are racing each other, two seconds up the road. Go and catch them.");
  expect(renderRaceEngineerEvent(eventOf("battle-ahead", { carCount: 3, gapSeconds: 2 }))?.text).toBe("Three cars ahead are fighting, two seconds up the road. Go and catch them.");
  expect(renderRaceEngineerEvent(eventOf("battle-ahead", { carCount: 3 }))?.text).toBe("Three cars ahead are fighting. Go and catch them.");
  expect(renderRaceEngineerEvent(eventOf("battle-ahead", { carCount: 2 }))?.segmentIds).toEqual(["race-engineer.battle-ahead"]);
});

test("hazard callouts round the distance to 50 m and fall back without one", () => {
  expect(renderRaceEngineerEvent(eventOf("hazard-stopped-ahead", { carCount: 1, distanceM: 180 }), { seed: "a" })?.text).toMatch(/^Car stopped on track (two hundred metres ahead, )?could be a crash|^Car stopped on track ahead, could be a crash\. Watch out\.$/);
  expect(renderRaceEngineerEvent(eventOf("hazard-stopped-ahead", { carCount: 1, distanceM: 180 }))?.text).toBe("Car stopped on track two hundred metres ahead, could be a crash. Watch out.");
  expect(renderRaceEngineerEvent(eventOf("hazard-stopped-ahead", { carCount: 1 }))?.text).toBe("Car stopped on track ahead, could be a crash. Watch out.");
  expect(renderRaceEngineerEvent(eventOf("hazard-stopped-ahead", { carCount: 2, distanceM: 180 }))?.text).toBe("Cars stopped on track ahead, possible crash. Watch out.");
  expect(renderRaceEngineerEvent(eventOf("hazard-slow-ahead", { carCount: 1, distanceM: 120 }))?.text).toBe("Slow car ahead, one hundred metres.");
  expect(renderRaceEngineerEvent(eventOf("hazard-slow-ahead", { carCount: 1, distanceM: 10 }))?.text).toBe("Slow car ahead, fifty metres.");
  expect(renderRaceEngineerEvent(eventOf("hazard-slow-ahead", { carCount: 1 }))?.text).toBe("Slow car ahead, careful.");
  expect(renderRaceEngineerEvent(eventOf("hazard-slow-ahead", { carCount: 1 }))?.segmentIds).toEqual(["race-engineer.hazard-slow-ahead"]);
  expect(renderRaceEngineerEvent(eventOf("hazard-stopped-ahead", { carCount: 1 }))?.segmentIds).toEqual(["race-engineer.hazard-stopped-ahead"]);
});

test("incident callouts name the corner and car count when known", () => {
  expect(renderRaceEngineerEvent(eventOf("incident-crash", { carCount: 1, corner: "Turn 3" }))?.text).toBe("Someone's just crashed at Turn 3.");
  expect(renderRaceEngineerEvent(eventOf("incident-crash", { carCount: 1, corner: null }))?.text).toBe("Someone's just crashed on track.");
  expect(renderRaceEngineerEvent(eventOf("incident-crash", { carCount: 1, corner: "Turn 3", ahead: true }))?.text).toBe("Someone's just crashed ahead at Turn 3.");
  expect(renderRaceEngineerEvent(eventOf("incident-pileup", { carCount: 4, corner: "Eau Rouge" }))?.text).toBe("Messy group crash at Eau Rouge, four cars involved. Watch out.");
  expect(renderRaceEngineerEvent(eventOf("incident-pileup", { carCount: 2, corner: "Eau Rouge", ahead: true }))?.text).toBe("Messy group crash ahead at Eau Rouge, two cars involved. Watch out.");
  expect(renderRaceEngineerEvent(eventOf("incident-pileup", { carCount: 4, corner: null }))?.text).toBe("Messy group crash on track, four cars involved. Watch out.");
  expect(renderRaceEngineerEvent(eventOf("incident-pileup", { corner: null }))?.text).toBe("Messy group crash on track. Watch out.");
  expect(renderRaceEngineerEvent(eventOf("incident-crash", { corner: null }))?.segmentIds).toEqual(["race-engineer.incident-crash"]);
  expect(renderRaceEngineerEvent(eventOf("incident-pileup", { corner: null }))?.segmentIds).toEqual(["race-engineer.incident-pileup"]);
});
