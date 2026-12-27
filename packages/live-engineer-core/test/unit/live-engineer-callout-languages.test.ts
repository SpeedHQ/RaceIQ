import { LIVE_ENGINEER_CALLOUT_LANGUAGES, type LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import { expect, test } from "bun:test";
import damageCallouts from "@raceiq/live-engineer-core/contracts/damage-callouts.json";
import { type OpponentPaceRenderParametersV1 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import { composeRadioMessage, renderLapTime, renderOpponentLapPace, renderOpponentPace, renderOpponentPaceText, renderPreviewLine, renderRaceEngineerEvent, renderSpotter, spotterPhrases } from "@raceiq/live-engineer-core/live-engineer-renderer";
import { CALLOUT_LOCALES } from "../../src/callout-locales";
import { DAMAGE_LINE_COMPONENTS, DAMAGE_PARTS, FIXED_EVENT_KEYS, FLAG_KEYS, GAP_EVENT_KEYS, PLAN_EVENT_KEYS } from "../../src/callout-locales/types";
import { raceEventSource, type RaceEventV1 } from "@raceiq/live-engineer-core/race-events/contracts";

const NON_ENGLISH = LIVE_ENGINEER_CALLOUT_LANGUAGES.filter((language) => language !== "en");
const ENGLISH_LEAK = /\b(the|you|your|you're|lap|laps|tenths?|seconds?|fuel|ahead|behind|flag|car|pace|class|overall|left|right|clear|still)\b/i;

const eventOf = (eventKey: string, payload: RaceEventV1["payload"] = {}): RaceEventV1 => ({
  eventKey, family: "Fuel", eventId: `test/${eventKey}`, sessionId: "test", timelineEpoch: 1,
  sourceSequence: 1, sessionTimeMs: 10_000, source: raceEventSource("Fuel"), payload, evidenceSemanticIds: [],
});
const pace = (deltaMs: number, relation: OpponentPaceRenderParametersV1["relation"] = "within-class-pace"): OpponentPaceRenderParametersV1 =>
  ({ relation, scope: "class", playerLapNumber: 1, playerLapTimeMs: 60_000 + deltaMs, benchmarkLapTimeMs: 60_000, deltaMs, benchmarkKind: "session-best" });
const event = (language: LiveEngineerCalloutLanguage, eventKey: string, payload: RaceEventV1["payload"] = {}) =>
  renderRaceEngineerEvent(eventOf(eventKey, payload), { language })!;

test("every language table covers every key and every damage signal", () => {
  const componentsWithLines = damageCallouts.filter((signal) => "lines" in signal).map((signal) => signal.component).sort();
  const parts = [...new Set(damageCallouts.flatMap((signal) => "part" in signal && signal.part ? [signal.part] : []))].sort();
  expect<string[]>([...DAMAGE_LINE_COMPONENTS].sort()).toEqual(componentsWithLines);
  expect<string[]>([...DAMAGE_PARTS].sort()).toEqual(parts);
  for (const language of LIVE_ENGINEER_CALLOUT_LANGUAGES) {
    const locale = CALLOUT_LOCALES[language];
    expect(Object.keys(locale.fixed).sort()).toEqual([...FIXED_EVENT_KEYS].sort());
    expect(Object.keys(locale.gaps).sort()).toEqual([...GAP_EVENT_KEYS].sort());
    expect(Object.keys(locale.plan.leads).sort()).toEqual([...PLAN_EVENT_KEYS].sort());
    expect(Object.keys(locale.flags).sort()).toEqual([...FLAG_KEYS].sort());
    expect(Object.keys(locale.damage.parts).sort()).toEqual([...DAMAGE_PARTS].sort());
    expect(Object.keys(locale.damage.lines).sort()).toEqual([...DAMAGE_LINE_COMPONENTS].sort());
    for (const variants of [...Object.values(locale.fixed), ...Object.values(locale.flags), ...Object.values(locale.damage.lines)]) expect(variants.length).toBeGreaterThan(0);
    for (const level of [1, 2, 3] as const) expect(locale.damage.stage[level]("X").length).toBeGreaterThan(0);
  }
});

test("number words follow each language's grammar", () => {
  const words = (language: LiveEngineerCalloutLanguage, value: number) => CALLOUT_LOCALES[language].integerWords(value);
  expect([1, 21, 101, 340].map((value) => words("de", value))).toEqual(["eins", "einundzwanzig", "einhunderteins", "dreihundertvierzig"]);
  expect([21, 71, 80, 91, 200, 281].map((value) => words("fr", value))).toEqual(["vingt et un", "soixante et onze", "quatre-vingts", "quatre-vingt-onze", "deux cents", "deux cent quatre-vingt-un"]);
  expect([21, 23, 28, 180, 103].map((value) => words("it", value))).toEqual(["ventuno", "ventitré", "ventotto", "centottanta", "centotré"]);
  expect([21, 100, 101, 535].map((value) => words("es", value))).toEqual(["veintiuno", "cien", "ciento uno", "quinientos treinta y cinco"]);
  expect([100, 123].map((value) => words("pt", value))).toEqual(["cem", "cento e vinte e três"]);
  expect([21, 22, 33, 250].map((value) => words("nl", value))).toEqual(["eenentwintig", "tweeëntwintig", "drieëndertig", "tweehonderd vijftig"]);
});

test("renders lap times in the callout language", () => {
  expect(renderLapTime(113_200, undefined, { language: "de" }).text).toBe("Rundenzeit, eine Minute dreiundfünfzig Komma zwei.");
  expect(renderLapTime(113_200, undefined, { language: "fr" }).text).toBe("Temps au tour, une minute cinquante-trois virgule deux.");
  expect(renderLapTime(120_000, undefined, { language: "es" }).text).toBe("Tiempo de vuelta, dos minutos justos.");
  expect(renderLapTime(60_000, undefined, { language: "nl" }).text).toBe("Rondetijd, één minuut precies.");
});

test("agrees plural and singular pace deltas", () => {
  expect(renderOpponentPaceText(pace(400), "automatic", undefined, "de")).toBe("Du bist vier Zehntel vom Klassentempo entfernt.");
  expect(renderOpponentPaceText(pace(100), "automatic", undefined, "de")).toBe("Du bist ein Zehntel vom Klassentempo entfernt.");
  expect(renderOpponentPaceText(pace(1000), "automatic", undefined, "de")).toBe("Du bist eine Sekunde vom Klassentempo entfernt.");
  expect(renderOpponentPaceText(pace(2000), "automatic", undefined, "de")).toBe("Du bist zwei Sekunden vom Klassentempo entfernt.");
  expect(renderOpponentPaceText(pace(400), "automatic", undefined, "fr")).toBe("Tu es à quatre dixièmes du rythme de la classe.");
  expect(renderOpponentPaceText(pace(1000), "automatic", undefined, "fr")).toBe("Tu es à une seconde du rythme de la classe.");
  expect(renderOpponentPaceText(pace(2100), "automatic", undefined, "fr")).toBe("Tu es à deux virgule un secondes du rythme de la classe.");
  expect(renderOpponentPaceText(pace(500, "off-class-pace"), "automatic", undefined, "es")).toBe("Tu vuelta estuvo a medio segundo del ritmo de la clase.");
  expect(renderOpponentLapPace(pace(300), { language: "it" }).text).toBe("Nell'ultimo giro l'avversario ha fatto tre decimi meglio di te.");
});

test("renders fuel-laps lines with counted laps", () => {
  expect(event("de", "fuel-low", { remainingLaps: 3.4 }).text).toBe("Sprit ist knapp, noch etwa drei Runden.");
  expect(event("de", "fuel-low", { remainingLaps: 1.2 }).text).toBe("Sprit ist knapp, noch etwa eine Runde.");
  expect(event("fr", "fuel-low", { remainingLaps: 3.4 }).text).toBe("Carburant bas, il reste environ trois tours.");
  expect(event("fr", "fuel-low", { remainingLaps: 1.2 }).text).toBe("Carburant bas, il reste environ un tour.");
  expect(event("es", "fuel-critical", { remainingLaps: 0.4 }).text).toBe("Combustible crítico, para menos de una vuelta.");
});

test("renders position lines with place counts", () => {
  expect(event("de", "position-changed", { position: 3, previous: 5 }).text).toBe("Zwei Plätze gutgemacht, P drei. Super Arbeit, jetzt Abstand aufbauen.");
  expect(event("de", "position-changed", { position: 4, previous: 3 }).text).toBe("Einen Platz verloren, P vier.");
  expect(event("fr", "position-changed", { position: 3, previous: 5 }).text).toBe("Deux places gagnées, P trois. Super boulot, creuse l'écart.");
  expect(event("it", "position-changed", { position: 4, previous: 3 }).text).toBe("Persa una posizione, P quattro.");
});

test("renders spotter, preview and composed messages in the callout language", () => {
  expect(renderSpotter("car-left", { language: "de" }).text).toBe("Auto links.");
  expect(renderSpotter("three-wide-right", { language: "fr" }).text).toBe("Trois de front, à droite.");
  expect(renderPreviewLine("pit-pit-pit", { language: "it" })).toEqual({ lineId: "pit-pit-pit", text: "Box, box, box." });
  expect(spotterPhrases("es")).toContain("Coche a la izquierda. Coche a la derecha.");
  const composed = composeRadioMessage([renderSpotter("car-left", { language: "de" }), renderSpotter("still-there", { language: "de" })], "seed", "spoken", { language: "de" });
  expect(composed.text).toBe("Auto links. Noch da.");
  const romance = composeRadioMessage([renderSpotter("clear-left", { language: "fr" }), renderSpotter("clear-right", { language: "fr" })], "seed", "plain", { language: "fr" });
  expect(romance.text).toBe("Gauche libre. Droite libre.");
});

test("segment ids are identical across languages for the same input", () => {
  const segments = (language: LiveEngineerCalloutLanguage) => [
    renderLapTime(113_200, "seed", { language }).segmentIds,
    renderOpponentPace(pace(2100), { language }).segmentIds,
    renderOpponentLapPace(pace(-300), { language }).segmentIds,
    renderSpotter("three-wide-left", { language }).segmentIds,
    event(language, "fuel-low", { remainingLaps: 3.4 }).segmentIds,
    event(language, "position-changed", { position: 3, previous: 5 }).segmentIds,
    event(language, "flag-change", { previous: "green", current: "yellow" }).segmentIds,
    event(language, "damage-reported", { component: "engine", level: 2 }).segmentIds,
    event(language, "lap-completed", { lapTimeMs: 90_500, improvement: "faster" }).segmentIds,
  ];
  for (const language of NON_ENGLISH) expect(segments(language)).toEqual(segments("en"));
});

test("tested callouts contain no English in non-English output", () => {
  for (const language of NON_ENGLISH) {
    const lines = [
      renderLapTime(113_200, undefined, { language }).text,
      renderOpponentPaceText(pace(400), "automatic", undefined, language),
      renderOpponentPaceText(pace(1000, "off-class-pace"), "automatic", undefined, language),
      renderOpponentLapPace(pace(300), { language }).text,
      event(language, "fuel-low", { remainingLaps: 3.4 }).text,
      event(language, "position-changed", { position: 3, previous: 5 }).text,
      renderSpotter("car-left", { language }).text,
      event(language, "race-finished", { position: 7 }).text,
      event(language, "flag-change", { previous: "green", current: "yellow", sectors: [1, 2] }).text,
      event(language, "flag-change", { previous: "yellow", current: "yellow", sector: 2, clearedSector: 1 }).text,
    ];
    for (const line of lines) expect(line).not.toMatch(ENGLISH_LEAK);
  }
});

test("every language renders every fixed, gap, plan, damage and flag event", () => {
  const eventKeys = [
    ...FIXED_EVENT_KEYS.filter((key) => !key.startsWith("race-finished-")),
    ...PLAN_EVENT_KEYS,
    ...GAP_EVENT_KEYS.filter((key) => !key.endsWith("-explicit")),
  ];
  for (const language of NON_ENGLISH) {
    for (const key of eventKeys) {
      const rendered = event(language, key, { gapSeconds: 0.4, remainingStops: 2, nextStopLap: 12 });
      expect(rendered, `${language}/${key}`).not.toBeNull();
      expect(rendered.text.length).toBeGreaterThan(0);
      expect(rendered.segmentIds).toEqual(event("en", key, { gapSeconds: 0.4, remainingStops: 2, nextStopLap: 12 }).segmentIds);
    }
    for (const position of [1, 2, 3]) expect(event(language, "race-finished", { position }).text.length).toBeGreaterThan(0);
    for (const component of [...DAMAGE_LINE_COMPONENTS, ...damageCallouts.filter((signal) => "part" in signal).map((signal) => signal.component)]) {
      for (const level of [1, 2, 3]) {
        const rendered = renderRaceEngineerEvent(eventOf("damage-reported", { component, level }), { language });
        const english = renderRaceEngineerEvent(eventOf("damage-reported", { component, level }));
        expect(rendered === null, `${language}/${component}/${level}`).toBe(english === null);
      }
    }
    for (const current of ["black", "blue", "yellow", "red", "white", "checkered", "penalty", "black_white", "red_yellow_stripes", "orange"]) {
      expect(event(language, "flag-change", { previous: "green", current }).text.length).toBeGreaterThan(0);
    }
    for (const sector of [1, 2, 3]) {
      const rendered = event(language, "flag-change", { previous: "green", current: "yellow", sector });
      expect(rendered.text.length).toBeGreaterThan(0);
      expect(rendered.segmentIds).toEqual(event("en", "flag-change", { previous: "green", current: "yellow", sector }).segmentIds);
    }
    const multi = event(language, "flag-change", { previous: "green", current: "yellow", sectors: [1, 2] });
    expect(multi.text.length).toBeGreaterThan(0);
    expect(multi.segmentIds).toEqual(event("en", "flag-change", { previous: "green", current: "yellow", sectors: [1, 2] }).segmentIds);
    const cleared = event(language, "flag-change", { previous: "yellow", current: "yellow", sector: 2, clearedSector: 1 });
    expect(cleared.text.length).toBeGreaterThan(0);
    expect(cleared.segmentIds).toEqual(event("en", "flag-change", { previous: "yellow", current: "yellow", sector: 2, clearedSector: 1 }).segmentIds);
  }
});
