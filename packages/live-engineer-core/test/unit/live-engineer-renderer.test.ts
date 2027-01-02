import { expect, test } from "bun:test";
import { LIVE_ENGINEER_CALLOUT_LANGUAGES } from "@raceiq/shared/platform/i18n/callout-languages";
import { composeRadioMessage, renderRaceEngineerEvent, renderLapTime, renderOpponentLapPace, renderOpponentPace, renderOpponentPaceText, renderPreviewLine, renderSpotter, urgentPhrases, type LiveEngineerPhraseId } from "@raceiq/live-engineer-core/live-engineer-renderer";
import { CALLOUT_LOCALES } from "../../src/callout-locales";
import type { GapEventKey } from "../../src/callout-locales/types";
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
const texts = (eventKey: string, payload: RaceEventV1["payload"], seeds = 40) =>
  seeded((seed) => render(eventKey, payload, { seed })?.text, seeds);
const phrases = (eventKey: string, payload: RaceEventV1["payload"], seeds = 40) =>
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
  expect(render("flag-change", { previous: "yellow", current: "yellow", clearedSector: 2, scopedOut: true })?.text).toBe("Sector two clear.");
  expect(render("multiclass-traffic", { competitorIndex: 7, behind: true })?.text).toMatch(/behind/i);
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

test("only a fuel shortage over a lap asks for a stop, and worn tires are named when it is one wheel", () => {
  for (const text of texts("fuel-save-required", { reserveLaps: -0.8 })) expect(text ?? "").not.toMatch(/box|pit|stop/i);
  expect(render("fuel-box-required", { reserveLaps: -3 })?.text).toBe("We're about three laps short on fuel. Box this lap.");
  expect(phraseOf("fuel-box-required")).toBe(phrase("fuel-box-required.generic"));
  expect(render("tyres-cliff", { wheels: ["rearLeft"] })?.text).toBe("The rear left tire is at the cliff. Box this lap.");
  expect(render("tyres-dead", { wheels: ["frontLeft", "frontRight"] })?.text).toBe("The tires are dead. Box now.");
  expect(phraseOf("tyres-dead", { wheels: ["rearRight"] })).toBe(phrase("tyres-dead.one"));
});

test("damage wording escalates with each stage and reassures on light bodywork", () => {
  const stage = (component: string, level: number, stopFor: string[] = []) => [...texts("damage-reported", { component, level, stopFor })];
  expect([1, 2, 3].map((level) => phraseOf("damage-reported", { component: "front-left-wing", level }))).toEqual([
    phrase("damage.front-left-wing.1"), phrase("damage.front-left-wing.2"), phrase("damage.front-left-wing.3"),
  ]);
  for (const level of [1, 2, 3]) expect(stage("front-left-wing", level).every((text) => (text ?? "").includes("left side of the front wing"))).toBe(true);
  expect(stage("front-left-wing", 1).some((text) => /[Bb]ox|[Pp]it|repair/.test(text ?? ""))).toBe(false);
  for (const component of ["front-left-wing", "floor", "engine", "gearbox", "aero", "front-left-tyre"]) {
    for (const level of [2, 3]) expect(stage(component, level).some((text) => /\b[Bb]ox|\b[Pp]it\b|repair|fix/.test(text ?? "")), component).toBe(false);
  }
  expect(texts("damage-reported", { component: "front-left-suspension", level: 2, stopFor: ["front-left-suspension"] }, 400)).toEqual(new Set([
    "The front-left suspension is badly damaged. Box for repairs.",
    "The front-left suspension is in a bad way. We need to box.",
    "The front-left suspension won't last like that. Box for repairs.",
  ]));
  expect(stage("front-left-suspension", 3, ["front-left-suspension"]).every((text) => /[Bb]ox|repair|fix/.test(text ?? ""))).toBe(true);
  for (const component of ["front-left-tyre-flat", "rear-right-wheel-detached"]) expect(stage(component, 1).every((text) => /[Bb]ox/.test(text ?? "")), component).toBe(true);
  for (const level of [1, 2]) expect(texts("damage-reported", { component: "front-left-wing", level }, 400).size).toBe(10);
  expect(texts("damage-reported", { component: "front-left-wing", level: 3 }, 400).size).toBe(3);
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

test("gap callouts leave out the risk of a car that pulls away ahead", () => {
  for (const key of ["gap-ahead-growing", "gap-ahead-still-growing", "gap-ahead-reversed-growing"] as const) {
    expect(render(key, { gapSeconds: 3.2, riskReason: "incidents", riskLevel: "high" })?.text).not.toContain("risk");
  }
});

test("callouts use the name or number from the standings board, never the lobby number", () => {
  const risk = { carId: "7", driverName: null, carNumber: "7", reason: "incidents", level: "medium" };
  const text = (key: Parameters<typeof render>[0], payload: NonNullable<Parameters<typeof render>[1]>) => render(key, payload)?.text;
  expect(text("risky-driver-ahead", { ...risk, boardName: "Murphy", boardNumber: null })).toBe("Orange risk, Murphy ahead.");
  expect(text("risky-driver-ahead", { ...risk, boardName: null, boardNumber: "21" })).toContain("21");
  expect(text("risky-driver-ahead", { ...risk, boardName: null, boardNumber: null })).toBe("Orange risk ahead.");
  expect(text("risky-driver-ahead", risk)).toContain("7");
  const gap = { gapSeconds: 1.2, boardName: "Murphy", boardNumber: null };
  expect(text("gap-ahead-closing", gap)).toMatch(/^You're closing on Murphy, .+ gap\.$/);
  expect(text("gap-ahead-still-closing", gap)).toMatch(/^Murphy ahead, .+\.$/);
  expect(text("gap-ahead-closing", { ...gap, closingSPerLap: 0.3 })).toMatch(/^Gaining .+ on Murphy, .+ gap\.$/);
  expect(text("gap-behind-closing", { ...gap, boardName: null, boardNumber: "21" })).toMatch(/^Car 21 behind is closing/);
  expect(text("gap-ahead-growing", { ...gap, boardName: null })).not.toContain("null");
});

test("gap calls say the driver's name from telemetry when no standings board is read", () => {
  const text = (driverName: string | null) => render("gap-behind-closing", { gapSeconds: 1.2, driverName })?.text;
  expect(text("Kevin Estre")).toContain("Kevin Estre");
  expect(text(null)).not.toContain("null");
});

test("a driver is called without the initials in front of the name", () => {
  const spoken = (boardName: string) => render("risky-driver-ahead", { carId: "7", driverName: null, carNumber: "7", reason: "incidents", level: "medium", boardName, boardNumber: null })?.text;
  expect(spoken("A. Cooper")).toBe("Orange risk, Cooper ahead.");
  expect(spoken("A Cooper")).toBe("Orange risk, Cooper ahead.");
  expect(spoken("J.P. Montoya")).toBe("Orange risk, Montoya ahead.");
  expect(spoken("Al Unser")).toBe("Orange risk, Al Unser ahead.");
  expect(spoken("X")).toBe("Orange risk, X ahead.");
});

test("every voice language names the driver in gap callouts", () => {
  for (const locale of Object.values(CALLOUT_LOCALES)) {
    const { carNumbered, ...lines } = locale.gapNamed;
    expect(carNumbered).toContain("{number}");
    for (const [id, line] of Object.entries(lines)) {
      expect(line).toContain("{name}");
      expect(line).toContain("{gap}");
      expect(line.includes("{rate}")).toBe(id === "gaining" || id === "losing");
    }
  }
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
  expect(render("gap-ahead-closing", { gapSeconds: 0.8, closingSPerLap: 0.4 }, { contextFree: true })?.text).toBe("Gaining four tenths on the car ahead, eight tenths gap.");
  expect(render("gap-ahead-growing", { gapSeconds: 0.8, closingSPerLap: -1.2 }, { contextFree: true })?.text).toBe("The car ahead is pulling away, eight tenths gap.");
  expect(render("gap-ahead-closing", { gapSeconds: 10.3, closingSPerLap: 55.5 }, { contextFree: true })?.text).toBe("You're closing on the car ahead, ten point three seconds gap.");
  expect(render("gap-ahead-closing", { gapSeconds: 25.5, closingSPerLap: 151.1 }, { contextFree: true })?.text).toBe("You're closing on the car ahead, twenty-five point five seconds gap.");
  expect(render("gap-ahead-closing", { gapSeconds: 10.3, closingSPerLap: 0.5 }, { contextFree: true })?.text).toBe("Gaining half a second on the car ahead, ten point three seconds gap.");
  expect(render("gap-behind-closing", { closingSPerLap: 0.5 }, { contextFree: true })?.text).not.toMatch(/Gaining|Losing/);
  expect(render("gap-behind-still-growing", { gapSeconds: 2, closingSPerLap: -0.3 }, { contextFree: true })?.text).toBe("Still pulling away from the car behind, two seconds gap.");
  expect(render("gap-ahead-closing", { gapSeconds: 0.8, closingSPerLap: null }, { contextFree: true })?.text).toBe("You're closing on the car ahead, eight tenths gap.");
  expect(phraseOf("battle-ahead", { carCount: 2, gapSeconds: 2 })).toBe(phrase("battle-ahead.two-cars.with-gap"));
  expect(phraseOf("battle-ahead", { carCount: 3, gapSeconds: 2 })).toBe(phrase("battle-ahead.three-cars.with-gap"));
  expect(phraseOf("battle-ahead", { carCount: 3 })).toBe(phrase("battle-ahead.three-cars.no-gap"));
  expect(phraseOf("battle-ahead", { carCount: 2 })).toBe(phrase("battle-ahead.two-cars.no-gap"));
  expect(phraseOf("battle-ahead", { distant: true, gapSeconds: 12 })).toBe(phrase("battle-ahead.next-car-gap"));
  expect(render("battle-ahead", { distant: true, gapSeconds: 12 })?.text).toBe("Gap to next car is twelve seconds.");
  expect(render("battle-ahead", { carCount: 3, gapSeconds: 2 })?.text).toBe("Three cars ahead are fighting, two seconds up the road. Go and catch them.");
  expect(render("battle-ahead", { carCount: 2 })?.segmentIds).toEqual(["race-engineer.battle-ahead"]);
});

test("a stopped or slow car is called by side and distance, rounded down to 100 m", () => {
  for (const kind of ["hazard-slow-ahead", "hazard-stopped-ahead"]) {
    const spoken = (payload: Record<string, string | number>) => render(kind, { carCount: 1, ...payload })?.text;
    expect(spoken({ side: "left", distanceM: 400 })).toBe("Caution left side, four hundred metres.");
    expect(spoken({ side: "right", distanceM: 299 })).toBe("Caution right side, two hundred metres.");
    expect(spoken({ side: "centre", distanceM: 100 })).toBe("Caution in the middle, one hundred metres.");
    expect(spoken({ distanceM: 640 })).toBe("Caution ahead, five hundred metres.");
    expect(spoken({ side: "left", distanceM: 99 })).toBe("Caution left side, fifty metres.");
    expect(spoken({ side: "left", distanceM: 49 })).toBe("Caution left side.");
    expect(spoken({})).toBe("Caution ahead.");
  }
  expect(phraseOf("hazard-slow-ahead", { carCount: 1, side: "left" })).toBe(phrase("hazard-slow-ahead.left"));
  expect(phraseOf("hazard-stopped-ahead", { carCount: 2 })).toBe(phrase("hazard-stopped-ahead.ahead"));
  expect(render("hazard-stopped-ahead", { carCount: 1 })?.segmentIds).toEqual(["race-engineer.hazard-stopped-ahead"]);
});

test("cars across the track name the gap, or that there is none", () => {
  const spoken = (payload: Record<string, string | number | boolean | null>) => render("hazard-stopped-ahead", { carCount: 1, distanceM: 180, ...payload })?.text;
  expect(spoken({ side: "left", blocking: true, coverage: 0.7, clearSide: "right" })).toBe("Stopped car ahead. Gap on the right.");
  expect(spoken({ side: "centre", blocking: true, coverage: 1, clearSide: "none" })).toBe("Track blocked ahead. Slow down.");
  expect(spoken({ carCount: 3, side: "left", blocking: true, coverage: 0.4, clearSide: "right" })).toBe("Cars stopped ahead. Gap on the right.");
  expect(spoken({ carCount: 3, side: "left", blocking: false, coverage: 0, clearSide: "right" })).toBe("Caution left side, one hundred metres.");
});

test("an incident is called without its corner or car count and says how to get past", () => {
  const crash = render("incident-crash", { carCount: 1, corner: "Turn 3", ahead: true });
  expect(crash?.text).toBe("Incident ahead.");
  expect(crash?.segmentIds).toEqual(["race-engineer.incident-crash"]);
  expect(render("incident-pileup", { carCount: 4, corner: "Turn 3", ahead: true })?.text).toBe("Multi-car incident ahead.");
  const base = { carCount: 1, corner: "Turn 3", ahead: true, onTrack: true };
  const gap = render("incident-crash", { ...base, clearSide: "left" });
  expect(gap?.phraseId).toBe(phrase("incident-crash.track-gap"));
  expect(gap?.text).toBe("Incident ahead. Gap on the left.");
  expect(render("incident-crash", { ...base, clearSide: "none" })?.text).toBe("Incident ahead. Track blocked.");
  expect(render("incident-crash", { ...base, onTrack: false })?.text).toBe("Incident ahead. Cars off track.");
});

const expectPrepared = (
  prepared: Set<string>, language: (typeof LIVE_ENGINEER_CALLOUT_LANGUAGES)[number], eventKey: string,
  payload: RaceEventV1["payload"], clearSides: (string | null)[],
) => {
  for (const clearSide of clearSides)
    for (const coverage of [0, 0.3, 0.8])
      for (const onTrack of [true, false]) {
        const text = renderRaceEngineerEvent(eventOf(eventKey, { ...payload, clearSide, coverage, blocking: onTrack, onTrack }), { language })!.text;
        expect(prepared.has(text)).toBe(true);
      }
};

test("every hazard and incident line is on the prepared list, in every language", () => {
  const sides = ["left", "centre", "right", "none", null];
  for (const language of LIVE_ENGINEER_CALLOUT_LANGUAGES) {
    const prepared = new Set(urgentPhrases(language));
    for (const eventKey of ["hazard-slow-ahead", "hazard-stopped-ahead", "incident-crash", "incident-pileup"])
      for (const [carCount, distanceM] of [[1, 40], [1, 180], [3, 420], [1, 700]])
        for (const side of sides.filter((value) => value !== "none"))
          expectPrepared(prepared, language, eventKey, { carCount, distanceM, side }, sides);
  }
});

test("damage to several parts shares one line that keeps the first part's segment", () => {
  expect(render("damage-reported", { component: "floor", level: 2, others: ["diffuser"] }, { voiceMode: "exact-response" })).toEqual({
    textKey: "live_engineer_damage_group",
    phraseId: phrase("damage-group.2"),
    text: "Heavy damage: floor and diffuser.",
    segmentIds: ["race-engineer.damage-heavy-floor"],
    voiceMode: "exact-response",
  });
  const floorGroup = (others: string[], level: number, stopFor: string[] = []) => render("damage-reported", { component: "floor", level, others, stopFor })?.text;
  expect(floorGroup(["diffuser", "sidepod", "rear-wing"], 3)).toBe("Critical damage all over the car.");
  expect(floorGroup(["diffuser"], 3)).toBe("Critical damage: floor and diffuser.");
  expect(floorGroup(["rear-left-suspension"], 2, ["rear-left-suspension"])).toBe("Critical damage: floor and rear-left suspension. Box for repairs.");
  expect(floorGroup(["diffuser", "sidepod", "rear-left-suspension"], 2, ["rear-left-suspension"])).toBe("Critical damage: rear-left suspension. Box for repairs.");
  expect(phraseOf("damage-reported", { component: "floor", level: 1, others: [] })).toBe(phrase("damage.floor.1"));
  for (const payload of [{ component: "unknown-part", level: 1 }, { component: "floor", level: 4 }, { component: 7, level: 1 }]) expect(render("damage-reported", payload)).toBeNull();
});

test("a repeated flag leads with now, except for reminders and cleared flags", () => {
  const followUp = (payload: RaceEventV1["payload"]) => render("flag-change", { previous: "red", ...payload }, { flagFollowUp: true })?.text;
  expect(followUp({ current: "yellow" })).toBe("Now yellow flag.");
  expect(followUp({ current: "yellow", sector: 2 })).toBe("Now yellow flag in sector two.");
  expect(followUp({ current: "yellow", reminder: true })).toBe("Yellow flag.");
  expect(followUp({ current: "none", sector: 2 })).toBe(render("flag-change", { previous: "red", current: "none" })?.text);
});

test("an unknown flag or unusable lap time falls back to the event's fixed line", () => {
  expect(render("flag-change", { previous: "red", current: "purple" })).toEqual({
    textKey: "live_engineer_flag-change", phraseId: phrase("flag-change"), text: "Flag changed.", segmentIds: ["race-engineer.flag-change"], voiceMode: "automatic",
  });
  const unusableLapTimes: RaceEventV1["payload"][] = [{}, { time: 0 }, { lapTimeMs: 0, time: 92.417 }];
  for (const payload of unusableLapTimes) {
    expect(render("lap-completed", payload)).toEqual({
      textKey: "live_engineer_lap-completed", phraseId: phrase("lap-completed"), text: "Lap done.", segmentIds: ["race-engineer.lap-completed"], voiceMode: "automatic",
    });
  }
});

test("events keep their own text key when they borrow another line's segment", () => {
  expect(render("race-finished", { position: 1 })).toMatchObject({ textKey: "live_engineer_race-finished", phraseId: phrase("race-finished-p1"), segmentIds: ["race-engineer.race-finished-p1"] });
  expect(render("race-finished", { position: 4 })).toMatchObject({ phraseId: phrase("race-finished.with-position"), segmentIds: ["race-engineer.race-finished"] });
  expect(render("race-time-remaining", { minutesRemaining: 5 })).toMatchObject({ textKey: "live_engineer_race-time-remaining", segmentIds: ["race-engineer.race-time-5-minutes"] });
  expect(render("pit-this-lap")).toMatchObject({ textKey: "live_engineer_pit-this-lap", segmentIds: [] });
});
