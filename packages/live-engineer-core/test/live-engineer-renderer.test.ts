import { expect, test } from "bun:test";
import { composeRadioMessage, renderRaceEngineerEvent, renderLapTime, renderOpponentLapPace, renderOpponentPace, renderOpponentPaceText, renderPreviewLine, renderSpotter, type LiveEngineerPhraseId } from "@raceiq/live-engineer-core/live-engineer-renderer";
import type { GapEventKey } from "../src/callout-locales/types";
import { raceEventSource, type RaceEventV1 } from "@raceiq/live-engineer-core/race-events/contracts";

const phrase = (id: LiveEngineerPhraseId): LiveEngineerPhraseId => id;

const eventOf = (eventKey: string, payload: RaceEventV1["payload"] = {}, family: "Fuel" | "LapTimes" | "PitStops" | "FlagsMonitor" = "Fuel"): RaceEventV1 => ({
  eventKey, family, eventId: `test/${eventKey}`, sessionId: "test", timelineEpoch: 1,
  sourceSequence: 1, sessionTimeMs: 10_000, source: raceEventSource(family), payload, evidenceSemanticIds: [],
});
const render = (eventKey: string, payload: RaceEventV1["payload"] = {}, options: Parameters<typeof renderRaceEngineerEvent>[1] = {}) =>
  renderRaceEngineerEvent(eventOf(eventKey, payload), options);
const phraseOf = (eventKey: string, payload: RaceEventV1["payload"] = {}, options: Parameters<typeof renderRaceEngineerEvent>[1] = {}) =>
  render(eventKey, payload, options)?.phraseId;
const seeded = <T>(pick: (seed: string) => T, seeds = 40): Set<T> => new Set(Array.from({ length: seeds }, (_, index) => pick(`decision-${index}`)));
const texts = (eventKey: string, payload: Record<string, string | number | boolean | null>, seeds = 40) =>
  seeded((seed) => render(eventKey, payload, { seed })?.text, seeds);
const phrases = (eventKey: string, payload: Record<string, string | number | boolean | null>, seeds = 40) =>
  seeded((seed) => render(eventKey, payload, { seed })?.phraseId, seeds);
const lapCompleted = (improvement?: string, seed?: string) => renderRaceEngineerEvent({
  ...eventOf("lap-completed", improvement ? { lap: 2, time: 92.417, improvement } : { lap: 2, time: 92.417 }, "LapTimes"),
  sessionTimeMs: 92_417,
  sourceSequence: 2,
}, { seed })!;

test("renders compound v3 pace and lap recipes", () => {
  const base = { relation: "within-class-pace" as const, scope: "class" as const, playerLapNumber: 1, playerLapTimeMs: 60_400, benchmarkLapTimeMs: 60_000, deltaMs: 400, benchmarkKind: "session-best" as const };
  expect(renderOpponentPaceText(base)).toBe("You're four tenths from class pace.");
  expect(renderOpponentPace(base)).toMatchObject({ phraseId: phrase("pace.within-class-pace.class"), textKey: "live_engineer_opponent_within_pace", segmentIds: ["pace.lead.you-are", "number.tenth.4", "pace.tail.seconds-from-class"] });
  expect(renderOpponentPaceText({ ...base, deltaMs: 141_800 })).toBe("You're two twenty-one point eight from class pace.");
  const off = { ...base, relation: "off-class-pace" as const, scope: "overall" as const, deltaMs: 900 };
  expect(renderOpponentPaceText(off)).toBe("Your lap was nine tenths off overall pace.");
  expect(renderOpponentPace(off)).toMatchObject({ phraseId: phrase("pace.off-class-pace.overall"), segmentIds: ["lap.lead.your-lap-was", "number.tenth.9", "pace.tail.seconds-off-overall"] });
  expect(renderOpponentPace(off, { continuation: true })).toMatchObject({ phraseId: phrase("pace.off-class-pace.overall"), segmentIds: ["number.tenth.9", "pace.tail.seconds-off-overall"] });
  const fastest = { ...base, relation: "fastest-in-class" as const, scope: "overall" as const, deltaMs: -100 };
  expect(renderOpponentPaceText(fastest)).toBe("Fastest overall.");
  expect(renderOpponentPace(fastest)).toMatchObject({ phraseId: phrase("pace.fastest-in-class.overall"), segmentIds: ["phrase.fastest.overall"] });
  expect(renderOpponentPace({ ...base, deltaMs: 1000 }, { voiceMode: "exact-response" }).segmentIds).toEqual(["pace.lead.you-are", "number.integer.1", "pace.tail.second-from-class"]);
  expect(renderOpponentLapPace({ ...base, deltaMs: 0 })).toMatchObject({ phraseId: phrase("opponent-lap.same"), segmentIds: ["opponent-lap.same-pace"] });
  expect(renderLapTime(92_417)).toMatchObject({ phraseId: phrase("lap-time"), text: "Lap time, one thirty-two point four.", segmentIds: ["lap.lead.your-lap-was", "lap.body.1-32", "lap.tenth.4"] });
  expect(renderLapTime(59_950)).toMatchObject({ text: "Lap time, one minute flat.", segmentIds: ["lap.lead.your-lap-was", "lap.body.1-00", "lap.tail.flat"] });
  expect(renderLapTime(0).segmentIds).toEqual([]);
  expect(lapCompleted()).toMatchObject({
    phraseId: phrase("lap-completed"),
    text: "Lap time, one thirty-two point four.",
    segmentIds: ["lap.lead.your-lap-was", "lap.body.1-32", "lap.tenth.4"],
  });
});

test("personal bests always get encouragement; faster laps vary its placement", () => {
  const seeds = Array.from({ length: 40 }, (_, index) => `s${index}`);
  for (const seed of seeds) {
    const plain = lapCompleted(undefined, seed);
    const personalBest = lapCompleted("personal-best", seed);
    expect(plain.phraseId).toBe(phrase("lap-completed"));
    expect(personalBest.phraseId).toBe(phrase("lap-completed.personal-best"));
    expect(personalBest.text.endsWith(plain.text)).toBe(true);
    expect(personalBest.text).not.toBe(plain.text);
    expect(personalBest.segmentIds).toEqual(plain.segmentIds);
  }
  for (const seed of seeds) {
    const plain = lapCompleted(undefined, seed).text;
    const faster = lapCompleted("faster", seed);
    switch (faster.phraseId) {
      case "lap-completed.faster-prefix": expect(faster.text.endsWith(` ${plain}`) && faster.text !== plain).toBe(true); break;
      case "lap-completed.faster-suffix": expect(faster.text.startsWith(`${plain} `)).toBe(true); break;
      case "lap-completed.faster-unmarked": expect(faster.text).toBe(plain); break;
      default: throw new Error(`unexpected phrase ${faster.phraseId}`);
    }
  }
  expect([...seeds.reduce((found, seed) => found.add(lapCompleted("faster", seed).phraseId), new Set<LiveEngineerPhraseId>())].sort()).toEqual([
    phrase("lap-completed.faster-prefix"), phrase("lap-completed.faster-suffix"), phrase("lap-completed.faster-unmarked"),
  ]);
});

test("does not voice pit entry or pit exit", () => {
  for (const eventKey of ["pit-entry", "pit-exit"]) {
    expect(renderRaceEngineerEvent(eventOf(eventKey, { status: eventKey === "pit-entry" ? "in-pit" : "out-of-pit" }, "PitStops"))).toBeNull();
  }
});

test("skips green and clear when one follows the other but announces them after other flags", () => {
  const flagChange = (previous: string, current = "none") => renderRaceEngineerEvent(eventOf("flag-change", { previous, current }, "FlagsMonitor"));
  expect(flagChange("green")).toBeNull();
  expect(flagChange("yellow")).toMatchObject({ phraseId: phrase("flag-change.none"), segmentIds: ["race-engineer.flags-cleared"] });
  expect(flagChange("none", "green")).toBeNull();
  expect(flagChange("yellow", "green")).toMatchObject({ phraseId: phrase("flag-change.green"), segmentIds: ["race-engineer.green-flag"] });
});

test("names the active sector in yellow flag callouts", () => {
  expect(render("flag-change", { previous: "green", current: "yellow", sector: 2 })).toMatchObject({
    phraseId: phrase("flag-change.yellow"), text: "Yellow flag in sector two.", segmentIds: ["race-engineer.yellow-flag"],
  });
  expect(render("flag-change", { previous: "yellow", current: "yellow", sector: 3 })?.text).toBe("Yellow flag in sector three.");
  expect(render("flag-change", { previous: "green", current: "yellow", sectors: [1, 2] })?.text).toBe("Yellow flag in sectors one and two.");
  expect(render("flag-change", { previous: "yellow", current: "yellow", sectors: [1, 2, 3] })?.text).toBe("Yellow flag in sectors one, two and three.");
  expect(render("flag-change", { previous: "green", current: "yellow" })?.text).toBe("Yellow flag.");
});

test("shortens a cleared sector while a yellow remains", () => {
  const event = (cleared: number | readonly number[], remaining: number | readonly number[]) => render("flag-change", {
    previous: "yellow", current: "yellow",
    ...(Array.isArray(remaining) ? { sectors: remaining } : { sector: remaining }),
    ...(Array.isArray(cleared) ? { clearedSectors: cleared } : { clearedSector: cleared }),
  }, { flagFollowUp: true });
  expect(event(1, 2)?.text).toBe("Sector one clear, sector two still yellow.");
  expect(event([1, 3], 2)?.text).toBe("Sectors one and three clear, sector two still yellow.");
  expect(event(1, [2, 3])?.text).toBe("Sector one clear, sectors two and three still yellow.");
  expect(event([1, 2], [3])?.text).toBe("Sectors one and two clear, sector three still yellow.");
});

test("preserves fixed developer preview lines", () => {
  expect(renderPreviewLine("tires-cold")).toEqual({ lineId: "tires-cold", text: "Tires are cold." });
  expect(renderPreviewLine("tires-optimal")).toEqual({ lineId: "tires-optimal", text: "Tires are optimal." });
  expect(renderPreviewLine("pit-this-lap")).toEqual({ lineId: "pit-this-lap", text: "Box this lap." });
  expect(renderPreviewLine("pit-pit-pit")).toEqual({ lineId: "pit-pit-pit", text: "Box box box." });
});

test("variant choice is deterministic per seed and varies across seeds", () => {
  const first = render("tyres-hot", {}, { seed: "decision-7" });
  expect(render("tyres-hot", {}, { seed: "decision-7" })).toEqual(first);
  expect(first?.phraseId).toBe(phrase("tyres-hot"));
  expect(render("tyres-hot")?.text).toBe("Tires are hot.");
  expect(texts("tyres-hot", {}).size).toBeGreaterThan(1);
  expect(texts("tyres-hot", {}).size).toBeLessThanOrEqual(3);
  expect([...phrases("tyres-hot", {})]).toEqual([phrase("tyres-hot")]);
});

test("spotter renders one fixed phrase per state", () => {
  const states = ["clear", "car-left", "car-right", "still-there", "three-wide-left", "three-wide-right", "clear-left", "clear-right"] as const;
  expect(Object.fromEntries(states.map((state) => [state, renderSpotter(state).text]))).toEqual({
    clear: "Clear.",
    "car-left": "Car left.",
    "car-right": "Car right.",
    "still-there": "Still there.",
    "three-wide-left": "Three wide, left.",
    "three-wide-right": "Three wide, right.",
    "clear-left": "Clear left.",
    "clear-right": "Clear right.",
  });
  expect(states.map((state) => renderSpotter(state).phraseId)).toEqual([
    phrase("spotter.clear"), phrase("spotter.car-left"), phrase("spotter.car-right"), phrase("spotter.still-there"),
    phrase("spotter.three-wide-left"), phrase("spotter.three-wide-right"), phrase("spotter.clear-left"), phrase("spotter.clear-right"),
  ]);
});

test("variants never change segment identity, phrase identity or textKey", () => {
  for (let index = 0; index < 12; index += 1) {
    const rendered = render("fuel-low", { remainingLaps: 3.4 }, { seed: `d${index}` });
    expect(rendered).toMatchObject({ textKey: "live_engineer_fuel-low", phraseId: phrase("fuel-low.with-laps"), segmentIds: ["race-engineer.fuel-low"] });
    expect(renderSpotter("car-right").segmentIds).toEqual(["spotter.car-right"]);
  }
  expect(renderSpotter("clear").segmentIds).toEqual([]);
});

test("position change uses payload when present and falls back otherwise", () => {
  expect(phraseOf("position-changed", { position: 5, previous: 7 })).toBe(phrase("position-changed.gained-many"));
  expect(phraseOf("position-changed", { position: 5, previous: 6 })).toBe(phrase("position-changed.gained-one"));
  expect(phraseOf("position-changed", { position: 6, previous: 5 })).toBe(phrase("position-changed.lost"));
  expect(phraseOf("position-changed", { position: 5 })).toBe(phrase("position-changed.current"));
  expect(phraseOf("position-changed", { position: Number.NaN })).toBe(phrase("position-changed.unknown"));
  expect(phraseOf("position-changed")).toBe(phrase("position-changed.unknown"));
  expect(render("position-changed")?.segmentIds).toEqual(["race-engineer.position-changed"]);
  expect(render("position-changed", { position: 5, previous: 7 })?.text).toContain("two places");
  expect(render("position-changed", { position: 5 })?.text).toBe("P five.");
});

test("fuel, final lap, race time and gap lines use payload numbers and never invent them", () => {
  expect(phraseOf("fuel-low", { remainingLaps: 3.4 })).toBe(phrase("fuel-low.with-laps"));
  expect(phraseOf("fuel-low", { remainingLaps: 0.6 })).toBe(phrase("fuel-low.with-laps"));
  expect(phraseOf("fuel-low", { remainingLaps: Number.NaN })).toBe(phrase("fuel-low.generic"));
  expect(phraseOf("fuel-low")).toBe(phrase("fuel-low.generic"));
  expect(render("fuel-low", { remainingLaps: 3.4 })?.text).toBe("Fuel is low, about three laps left.");
  expect(render("fuel-low", { remainingLaps: 0.6 })?.text).toBe("Fuel is low, less than a lap left.");
  expect([...phrases("fuel-critical", { remainingLaps: 2.2 })]).toEqual([phrase("fuel-critical.with-laps")]);
  expect(phraseOf("final-lap", { lap: 5, totalLaps: 5 }, { seed: "x" })).toBe(phrase("final-lap.counted"));
  expect(phraseOf("final-lap", { lap: 4, totalLaps: 5 }, { seed: "x" })).toBe(phrase("final-lap.generic"));
  expect(phraseOf("race-time-remaining", { minutesRemaining: 10 })).toBe(phrase("race-time-10-minutes"));
  expect(phraseOf("race-time-remaining", { minutesRemaining: 1 })).toBe(phrase("race-time-1-minute"));
  expect(render("race-time-remaining", { minutesRemaining: 10 })?.text).toBe("Ten minutes remaining.");
  expect(render("race-time-remaining", { minutesRemaining: 7 })).toBeNull();
  expect(phraseOf("gap-ahead-closing", { gapSeconds: 0.8 })).toBe(phrase("gap-ahead-closing.with-gap"));
  expect(phraseOf("gap-ahead-closing")).toBe(phrase("gap-ahead-closing.generic"));
  expect(render("gap-ahead-closing", { gapSeconds: 0.8 })?.text).toContain("eight tenths");
});

test("critical flags keep one phrase per flag for every seed", () => {
  for (const current of ["black", "red", "orange"]) {
    expect(texts("flag-change", { current }).size).toBe(1);
  }
  expect([...phrases("flag-change", { current: "black" })]).toEqual([phrase("flag-change.black")]);
  expect([...phrases("flag-change", { current: "red" })]).toEqual([phrase("flag-change.red")]);
  expect([...phrases("flag-change", { current: "orange" })]).toEqual([phrase("flag-change.mechanical")]);
  expect([...phrases("fuel-critical", {})]).toEqual([phrase("fuel-critical.generic")]);
});

test("damage wording escalates with each stage and reassures on light bodywork", () => {
  const stage = (component: string, level: number) => [...texts("damage-reported", { component, level })];
  expect([1, 2, 3].map((level) => phraseOf("damage-reported", { component: "front-left-wing", level }))).toEqual([
    phrase("damage.front-left-wing.1"), phrase("damage.front-left-wing.2"), phrase("damage.front-left-wing.3"),
  ]);
  for (const level of [1, 2, 3]) expect(stage("front-left-wing", level).every((text) => (text ?? "").includes("left side of the front wing"))).toBe(true);
  expect(stage("front-left-wing", 1).some((text) => /[Bb]ox|[Pp]it|repair/.test(text ?? ""))).toBe(false);
  expect(stage("front-left-wing", 3).every((text) => /[Bb]ox|[Pp]it|repair|fix/.test(text ?? ""))).toBe(true);
  for (const level of [1, 2, 3]) expect(texts("damage-reported", { component: "front-left-wing", level }, 400).size).toBe(10);
  expect(texts("damage-reported", { component: "left-bodywork", level: 1 }, 400).size).toBe(10);
  expect(phraseOf("damage-reported", { component: "left-bodywork", level: 1 })).toBe(phrase("damage.left-bodywork.1"));
  expect(render("damage-reported", { component: "left-bodywork", level: 1 })?.text).toBe("You've got some dents on the left, we should be fine to continue.");
  expect(render("damage-reported", { component: "left-bodywork", level: 2 })).toBeNull();
  expect(render("damage-reported", { component: "front-left-wing", level: 3 })?.segmentIds).toEqual(["race-engineer.damage-severe-front-left-wing"]);
});

test("events that return null stay silent regardless of seed", () => {
  expect(render("pit-entry", {}, { seed: "x" })).toBeNull();
  expect(render("pit-exit", {}, { seed: "x" })).toBeNull();
  expect(render("unknown-event", {}, { seed: "x" })).toBeNull();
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
  expect(new Set(Array.from({ length: 30 }, (_, index) => renderLapTime(92_417, `s${index}`).phraseId))).toEqual(new Set([phrase("lap-time")]));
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
  expect(renderOpponentLapPace({ ...base, deltaMs: 300 })).toMatchObject({ phraseId: phrase("opponent-lap.opponent-faster"), text: "Opponent was three tenths faster last lap." });
  expect(renderOpponentLapPace({ ...base, deltaMs: -1200 })).toMatchObject({ phraseId: phrase("opponent-lap.you-faster"), text: "You were one point two seconds faster last lap." });
  expect(renderOpponentPace({ ...base, deltaMs: 1000 }).segmentIds).toEqual(["pace.lead.you-are", "number.integer.1", "pace.tail.second-from-class"]);
});

test("composeRadioMessage joins parts deterministically and preserves identity", () => {
  const lap = renderLapTime(92_417, "a");
  const pace = renderOpponentPace({ relation: "within-class-pace", scope: "class", playerLapNumber: 1, playerLapTimeMs: 60_200, benchmarkLapTimeMs: 60_000, deltaMs: 200, benchmarkKind: "session-best" }, { seed: "a" });
  const flag = render("tyres-hot")!;
  expect(composeRadioMessage([lap], "a")).toBe(lap);
  expect(composeRadioMessage([], "a")).toMatchObject({ text: "", phraseId: phrase("compose.empty"), segmentIds: [] });
  const two = composeRadioMessage([lap, pace], "a");
  expect(two.segmentIds).toEqual([...lap.segmentIds, ...pace.segmentIds]);
  expect(two.textKey).toBe(lap.textKey);
  expect(two.phraseId).toBe(phrase("lap-time"));
  expect(composeRadioMessage([lap, pace], "a")).toEqual(two);
  expect(composeRadioMessage([lap, pace])).toMatchObject({ text: `${lap.text} ${pace.text}` });
  const joined = new Set(Array.from({ length: 30 }, (_, index) => composeRadioMessage([lap, pace], `s${index}`).text));
  expect(joined.size).toBeGreaterThan(1);
  for (const text of joined) expect(text.toLowerCase()).toContain("two tenths");
  const three = composeRadioMessage([lap, pace, flag], "b");
  expect(three.segmentIds).toEqual([...lap.segmentIds, ...pace.segmentIds, ...flag.segmentIds]);
  expect(three.text.startsWith(lap.text.replace(/\.$/, ""))).toBe(true);
});

test("gap callouts append the neighbour's risk context", () => {
  const risky = render("gap-behind-closing", { gapSeconds: 0.8, riskReason: "track-cuts" });
  expect(risky?.phraseId).toBe(phrase("gap-behind-closing.with-gap.risky-medium"));
  expect(risky?.text).toEndWith("Orange risk.");
  expect(phraseOf("gap-ahead-closing", { riskReason: "incidents" })).toBe(phrase("gap-ahead-closing.generic.risky-medium"));
  expect(render("gap-ahead-closing", { gapSeconds: 0.8, riskReason: null })?.text).not.toContain("Orange risk");
  const high = render("gap-behind-closing", { gapSeconds: 0.8, riskReason: "incidents", riskLevel: "high" });
  expect(high?.phraseId).toBe(phrase("gap-behind-closing.with-gap.risky-high"));
  expect(high?.text).toEndWith("Red risk.");
  const standalone = render("risky-driver-behind", { carId: "7", driverName: "Ann", carNumber: null, reason: "incidents", level: "high" });
  expect(standalone?.phraseId).toBe(phrase("risky-driver-behind.named.high"));
  expect(standalone?.text).toBe("Red risk, Ann behind.");
  expect(render("risky-driver-behind", { carId: "7", driverName: "Ann", carNumber: null, reason: "incidents", level: "medium" })?.text).toBe("Orange risk, Ann behind.");
});

test("conversation-context gap keys render pronoun lines, explicit lines when context-free, and battle-ahead", () => {
  const keys = ["gap-ahead-still-closing", "gap-ahead-still-growing", "gap-behind-still-closing", "gap-behind-still-growing", "gap-ahead-reversed-closing", "gap-ahead-reversed-growing", "gap-behind-reversed-closing", "gap-behind-reversed-growing"] as const satisfies readonly GapEventKey[];
  for (const key of keys) {
    for (const { payload, detail } of [{ payload: { gapSeconds: 0.8 }, detail: "with-gap" }, { payload: {}, detail: "generic" }] as const) {
      const linked = render(key, payload, { seed: key });
      const explicit = render(key, payload, { seed: key, contextFree: true });
      expect(linked?.segmentIds).toEqual([`race-engineer.${key}`]);
      expect(explicit?.segmentIds).toEqual([`race-engineer.${key}-explicit`]);
      expect(linked?.phraseId).toBe(phrase(`${key}.${detail}`));
      expect(explicit?.phraseId).toBe(phrase(`${key}-explicit.${detail}`));
      expect(explicit?.text).not.toBe(linked?.text);
    }
  }
  expect(render("gap-behind-still-closing", { gapSeconds: 0.8 }, { contextFree: true })?.text).toBe("The car behind is still closing, eight tenths gap.");
  expect(render("gap-ahead-still-closing", { gapSeconds: 0.8 }, { contextFree: true })?.text).toBe("Still closing on the car ahead, eight tenths gap.");
  expect(render("gap-ahead-still-closing", { gapSeconds: 1.4 }, { seed: "any" })?.text).toBe("Now one point four seconds gap.");
  expect(render("gap-ahead-reversed-closing", { gapSeconds: 1.4 }, { seed: "any" })?.text).toBe("You're catching him again, one point four seconds gap.");
  expect(render("gap-ahead-closing", { gapSeconds: 0.8 }, { contextFree: true })?.text).toBe("You're closing on the car ahead, eight tenths gap.");
  expect(render("gap-ahead-closing", { gapSeconds: 83.4 }, { contextFree: true })?.text).toBe("You're closing on the car ahead, one minute twenty-three seconds gap.");
  expect(render("gap-ahead-closing", { gapSeconds: 60 }, { contextFree: true })?.text).toBe("You're closing on the car ahead, one minute gap.");
  expect(phraseOf("gap-ahead-closing", { gapSeconds: 0.8 }, { contextFree: true })).toBe(phrase("gap-ahead-closing.with-gap"));
  expect(render("gap-ahead-closing", { gapSeconds: 0.8, closingSPerLap: 0.4 }, { contextFree: true })?.text).toBe("You're closing on the car ahead, eight tenths gap. Reducing the gap by four tenths.");
  expect(render("gap-ahead-growing", { gapSeconds: 0.8, closingSPerLap: -1.2 }, { contextFree: true })?.text).toBe("The car ahead is pulling away, eight tenths gap.");
  expect(render("gap-ahead-closing", { gapSeconds: 10.3, closingSPerLap: 55.5 }, { contextFree: true })?.text).toBe("You're closing on the car ahead, ten point three seconds gap.");
  expect(render("gap-ahead-closing", { gapSeconds: 25.5, closingSPerLap: 151.1 }, { contextFree: true })?.text).toBe("You're closing on the car ahead, twenty-five point five seconds gap.");
  expect(render("gap-ahead-closing", { gapSeconds: 10.3, closingSPerLap: 0.5 }, { contextFree: true })?.text).toBe("You're closing on the car ahead, ten point three seconds gap. Reducing the gap by half a second.");
  expect(render("gap-behind-closing", { closingSPerLap: 0.5 }, { contextFree: true })?.text).not.toMatch(/You're losing|a lap|Reducing the gap|Gap to the car ahead/);
  expect(render("gap-behind-still-growing", { gapSeconds: 2, closingSPerLap: -0.3 }, { contextFree: true })?.text).toBe("Still pulling away from the car behind, two seconds gap.");
  expect(render("gap-ahead-closing", { gapSeconds: 0.8, closingSPerLap: null }, { contextFree: true })?.text).toBe("You're closing on the car ahead, eight tenths gap.");
  expect(phraseOf("battle-ahead", { carCount: 2, gapSeconds: 2 })).toBe(phrase("battle-ahead.two-cars.with-gap"));
  expect(phraseOf("battle-ahead", { carCount: 3, gapSeconds: 2 })).toBe(phrase("battle-ahead.three-cars.with-gap"));
  expect(phraseOf("battle-ahead", { carCount: 3 })).toBe(phrase("battle-ahead.three-cars.no-gap"));
  expect(phraseOf("battle-ahead", { carCount: 2 })).toBe(phrase("battle-ahead.two-cars.no-gap"));
  expect(render("battle-ahead", { carCount: 3, gapSeconds: 2 })?.text).toBe("Three cars ahead are fighting, two seconds up the road. Go and catch them.");
  expect(render("battle-ahead", { carCount: 2 })?.segmentIds).toEqual(["race-engineer.battle-ahead"]);
});

test("hazard callouts round the distance to 50 m and fall back without one", () => {
  expect([...phrases("hazard-stopped-ahead", { carCount: 1, distanceM: 180 })]).toEqual([phrase("hazard-stopped-ahead.with-distance")]);
  expect(phraseOf("hazard-stopped-ahead", { carCount: 1 })).toBe(phrase("hazard-stopped-ahead.no-distance"));
  expect(phraseOf("hazard-stopped-ahead", { carCount: 2, distanceM: 180 })).toBe(phrase("hazard-stopped-ahead.many"));
  expect(phraseOf("hazard-slow-ahead", { carCount: 1, distanceM: 120 })).toBe(phrase("hazard-slow-ahead.with-distance"));
  expect(phraseOf("hazard-slow-ahead", { carCount: 1, distanceM: 10 })).toBe(phrase("hazard-slow-ahead.with-distance"));
  expect(phraseOf("hazard-slow-ahead", { carCount: 1 })).toBe(phrase("hazard-slow-ahead.no-distance"));
  expect(render("hazard-stopped-ahead", { carCount: 1, distanceM: 180 })?.text).toBe("Car stopped on track two hundred metres ahead, could be a crash. Watch out.");
  expect(render("hazard-slow-ahead", { carCount: 1, distanceM: 120 })?.text).toBe("Slow car ahead, one hundred metres.");
  expect(render("hazard-slow-ahead", { carCount: 1, distanceM: 10 })?.text).toBe("Slow car ahead, fifty metres.");
  expect(render("hazard-slow-ahead", { carCount: 1 })?.segmentIds).toEqual(["race-engineer.hazard-slow-ahead"]);
  expect(render("hazard-stopped-ahead", { carCount: 1 })?.segmentIds).toEqual(["race-engineer.hazard-stopped-ahead"]);
});

test("incident callouts name the corner and car count when known", () => {
  expect(phraseOf("incident-crash", { carCount: 1, corner: "Turn 3" })).toBe(phrase("incident-crash.not-ahead.at-corner"));
  expect(phraseOf("incident-crash", { carCount: 1, corner: "Turn 3", ahead: true })).toBe(phrase("incident-crash.ahead.at-corner"));
  expect(phraseOf("incident-pileup", { carCount: 4, corner: "Eau Rouge" })).toBe(phrase("incident-pileup.not-ahead.at-corner.involved"));
  expect(phraseOf("incident-pileup", { carCount: 2, corner: "Eau Rouge", ahead: true })).toBe(phrase("incident-pileup.ahead.at-corner.involved"));
  expect(phraseOf("incident-pileup", { corner: "Eau Rouge" })).toBe(phrase("incident-pileup.not-ahead.at-corner.unspecified"));
  expect(render("incident-crash", { corner: "Turn 3" })?.segmentIds).toEqual(["race-engineer.incident-crash"]);
  expect(render("incident-pileup", { corner: "Turn 3" })?.segmentIds).toEqual(["race-engineer.incident-pileup"]);
  expect(render("incident-crash", { corner: "Turn 3" })?.text).toContain("Turn 3");
});

test("incident callouts on a straight name the corner before it", () => {
  const crash = render("incident-crash", { carCount: 1, corner: "Eau Rouge", afterCorner: true });
  expect(crash?.phraseId).toBe(phrase("incident-crash.not-ahead.after-corner"));
  expect(crash?.text).toBe("Incident after Eau Rouge.");
  expect(phraseOf("incident-pileup", { carCount: 3, corner: "Eau Rouge", afterCorner: true, ahead: true })).toBe(phrase("incident-pileup.ahead.after-corner.involved"));
});

test("incident callouts without a known corner are spoken as unlocated", () => {
  const crash = render("incident-crash", { carCount: 1, corner: null });
  expect(crash?.phraseId).toBe(phrase("incident-crash.not-ahead.unlocated"));
  expect(crash?.text).toBe("Incident on track. Watch out.");
  const pileup = render("incident-pileup", { carCount: 4, corner: null, ahead: true });
  expect(pileup?.phraseId).toBe(phrase("incident-pileup.not-ahead.unlocated.involved"));
  expect(pileup?.text).toBe("Four-car incident on track. Watch out.");
  expect(render("incident-pileup", { carCount: 2, corner: "Eau Rouge", ahead: true })?.text).toBe("Two-car incident ahead at Eau Rouge. Watch out.");
  expect(render("incident-pileup", { carCount: 1, corner: null })?.text).toBe("Multi-car incident on track. Watch out.");
});

test("incident pileup only warns the driver when the pileup is ahead", () => {
  const ahead = render("incident-pileup", { carCount: 2, corner: "Eau Rouge", ahead: true });
  const behind = render("incident-pileup", { carCount: 2, corner: "Eau Rouge", ahead: false });
  expect(ahead?.phraseId).toBe(phrase("incident-pileup.ahead.at-corner.involved"));
  expect(behind?.phraseId).toBe(phrase("incident-pileup.not-ahead.at-corner.involved"));
  expect(ahead?.text).toContain("Watch out");
  expect(behind?.text).not.toContain("Watch out");
});

test("a located stopped car names its side, the way around it, and a blocked track", () => {
  const spoken = (payload: Record<string, string | number | boolean | null>) => render("hazard-stopped-ahead", { carCount: 1, distanceM: 180, ...payload })?.text;
  expect(spoken({ side: "left", blocking: true, coverage: 0.2, clearSide: "right" })).toBe("Car stopped on the left, two hundred metres ahead. Go right.");
  expect(spoken({ side: "right", blocking: true, coverage: 0.2, clearSide: "left" })).toBe("Car stopped on the right, two hundred metres ahead. Go left.");
  expect(spoken({ side: "centre", blocking: true, coverage: 0.3, clearSide: "left" })).toBe("Car stopped in the middle of the track, two hundred metres ahead. Pick a side.");
  expect(spoken({ side: "right", blocking: false, coverage: 0, clearSide: "left" })).toBe("Car stopped off track on the right, two hundred metres ahead.");
  expect(spoken({ side: "left", blocking: true, coverage: 0.7, clearSide: "right" })).toBe("Car stopped across the track, two hundred metres ahead. Gap on the right.");
  expect(spoken({ side: "centre", blocking: true, coverage: 0.7, clearSide: "centre" })).toBe("Car stopped across the track, two hundred metres ahead. Gap in the middle.");
  expect(spoken({ side: "left", blocking: true, coverage: 1, clearSide: "none" })).toBe("Track blocked two hundred metres ahead. Slow down now.");
  expect(spoken({ carCount: 3, side: "left", blocking: true, coverage: 0.4, clearSide: "right" })).toBe("Cars stopped ahead, gap on the right. Watch out.");
  expect(spoken({ carCount: 3, side: "left", blocking: true, coverage: 1, clearSide: "none" })).toBe("Cars stopped ahead, track blocked. Slow down now.");
  expect(spoken({ carCount: 1, distanceM: 180 })).toBe("Car stopped on track two hundred metres ahead, could be a crash. Watch out.");
});

test("a pileup on the track says whether it blocks the way", () => {
  const base = { carCount: 3, corner: "turn 10", afterCorner: false, ahead: true };
  expect(render("incident-pileup", { ...base, onTrack: true, clearSide: "none" })?.text).toEndWith("Track is blocked.");
  expect(render("incident-pileup", { ...base, onTrack: true, clearSide: "left" })?.text).toEndWith("Gap on the left.");
  expect(render("incident-pileup", { ...base, onTrack: false, clearSide: "left" })?.text).toEndWith("Cars are off the track.");
  expect(render("incident-pileup", base)?.text).not.toContain("track.");
});

test("incident callouts name the gap instead of the incident side", () => {
  const crash = render("incident-crash", { carCount: 1, corner: "Turn 3", ahead: true, side: "left", onTrack: true, clearSide: "right" });
  expect(crash?.phraseId).toBe(phrase("incident-crash.ahead.at-corner.track-gap"));
  expect(crash?.text).toBe("Incident ahead at Turn 3. Gap on the right.");
  const unlocated = render("incident-crash", { carCount: 1, corner: null, ahead: true, side: "right", onTrack: true, clearSide: "left" });
  expect(unlocated?.phraseId).toBe(phrase("incident-crash.not-ahead.unlocated.track-gap"));
  expect(unlocated?.text).toBe("Incident on track. Watch out. Gap on the left.");
  const pileup = render("incident-pileup", { carCount: 3, corner: "Eau Rouge", ahead: true, side: "left", onTrack: true, clearSide: "right" });
  expect(pileup?.phraseId).toBe(phrase("incident-pileup.ahead.at-corner.involved.track-gap"));
  expect(pileup?.text).toBe("Three-car incident ahead at Eau Rouge. Watch out. Gap on the right.");
  const middle = render("incident-pileup", { carCount: 2, corner: null, ahead: true, side: "centre", onTrack: true, clearSide: "centre" });
  expect(middle?.phraseId).toBe(phrase("incident-pileup.not-ahead.unlocated.involved.track-gap"));
  expect(middle?.text).toBe("Two-car incident on track. Watch out. Gap in the middle.");
  const blocked = render("incident-crash", { carCount: 1, corner: "Turn 3", ahead: true, onTrack: true, clearSide: "none" });
  expect(blocked?.text).toBe("Incident ahead at Turn 3. Track is blocked.");
  const offTrack = render("incident-pileup", { carCount: 2, corner: "Turn 3", ahead: true, onTrack: false, clearSide: "left" });
  expect(offTrack?.text).toEndWith("Cars are off the track.");
});
