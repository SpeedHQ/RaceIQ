import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { LOCALE_CODES, type LocaleCode } from "@raceiq/shared/platform/i18n/locales";
import { SHARED_DIR } from "@raceiq/shared/platform/runtime/data-paths";
import { listTrackGuideSlugs, loadLocalizedTrackGuide, loadTrackGuide, localizeTrackGuide, trackGuideTranslationIssues } from "@raceiq/shared/racing/tracks/guide/data";
import type { TrackGuideFile, TrackGuideTranslationFile } from "@raceiq/shared/racing/tracks/guide/types";

const GUIDES_DIR = resolve(SHARED_DIR, "tracks", "guides");
const COMPLETE_LOCALES: LocaleCode[] = ["de"];

const english = (): TrackGuideFile => ({
  id: "fixture-ring",
  locale: "en",
  character: "Fast circuit that ends at Parabolica.",
  corners: [
    { key: "parabolica", name: "Parabolica", numbers: [1, 2], type: "long right (T1-T2)", technique: "Brake late, then aim for Turn 16", trap: "Running wide" },
    { key: "turn-1", name: "Turn 1", type: "tight left", technique: "Brake early", trap: "Locking up into Turn 16" },
    { key: "turn-16", name: "Turn 16", numbers: [16], type: "hairpin", technique: "Late apex", trap: "Early throttle" },
  ],
  priorityCorners: ["parabolica"],
  sources: "Fixture source",
});

const german = (): TrackGuideTranslationFile => ({
  id: "fixture-ring",
  locale: "de",
  character: "Schnelle Strecke, die an der Parabolica endet.",
  corners: [
    { key: "parabolica", name: "Parabolica", numbers: [1, 2], type: "lange Rechtskurve (T1-T2)", technique: "Brems spät und ziel dann auf Kurve 16", trap: "Weit hinausgetragen werden" },
    { key: "turn-1", name: "Turn 1", type: "enge Linkskurve", technique: "Brems früh", trap: "Blockierende Räder vor Kurve 16" },
    { key: "turn-16", name: "Turn 16", numbers: [16], type: "Haarnadel", technique: "Später Scheitelpunkt", trap: "Zu frühes Gas" },
  ],
});

const localize = (translation: unknown) => localizeTrackGuide(english(), JSON.stringify(translation), "de");

describe("showing a guide in another language", () => {
  test("a valid translation replaces the prose and nothing else", () => {
    const base = english();
    const { locale, guide } = localizeTrackGuide(base, JSON.stringify(german()), "de");
    const translated = german();
    expect(locale).toBe("de");
    expect(guide).toEqual({ ...english(), character: translated.character, corners: translated.corners });
    expect(base).toEqual(english());
  });

  test("a grammatical suffix on a corner name is accepted", () => {
    const translation = german();
    translation.character = "Schnelle Strecke mit der Parabolican am Ende.";
    expect(localize(translation).locale).toBe("de");
  });

  test.each([
    ["no translation file", null],
    ["a file that is not JSON", "{ \"id\": "],
    ["a file that holds null", "null"],
  ])("%s gives the English guide", (_case, text) => {
    expect(localizeTrackGuide(english(), text, "de")).toEqual({ locale: "en", guide: english() });
  });

  test("a guide without a file in the requested language is shown in English", () => {
    const base = { ...english(), id: "guide-that-ships-no-translation" };
    expect(loadLocalizedTrackGuide(base, "de")).toEqual({ locale: "en", guide: base });
  });
});

describe("a translation that breaks a rule", () => {
  type Corner = Record<string, unknown>;
  type Change = (translation: Record<string, unknown>, corners: Corner[]) => void;

  const cases: [name: string, change: Change, issue: string][] = [
    ["blank introduction", (t) => { t.character = "  "; }, "de/fixture-ring: character is empty"],
    ["blank corner text", (_, c) => { c[0].trap = ""; }, 'de/fixture-ring: corner "parabolica": trap is empty'],
    ["missing corner", (_, c) => { c.splice(1, 1); }, 'de/fixture-ring: corner "turn-1": missing'],
    ["extra corner", (_, c) => { c.push({ ...c[0], key: "invented" }); }, 'de/fixture-ring: corner "invented": not in the English guide'],
    ["duplicate corner", (_, c) => { c.push({ ...c[0] }); }, 'de/fixture-ring: corner "parabolica": listed twice'],
    ["reordered corners", (_, c) => { c.reverse(); }, 'de/fixture-ring: corner "parabolica": out of order'],
    ["corner that is not an object", (_, c) => { c[1] = null as unknown as Corner; }, "de/fixture-ring: corner 1: not an object"],
    ["changed turn numbers", (_, c) => { c[0].numbers = [1]; }, 'de/fixture-ring: corner "parabolica": numbers must stay [1,2]'],
    ["turn numbers English does not have", (_, c) => { c[1].numbers = [1]; }, 'de/fixture-ring: corner "turn-1": numbers must stay absent'],
    ["translated corner name", (_, c) => { c[1].name = "Kurve 1"; }, 'de/fixture-ring: corner "turn-1": name must stay "Turn 1"'],
    ["lost turn token", (_, c) => { c[0].type = "lange Rechtskurve (T1)"; }, 'de/fixture-ring: corner "parabolica": type must keep the turn tokens "T1 T2" (got "T1")'],
    ["added turn token", (_, c) => { c[2].trap = "Zu frühes Gas in T3"; }, 'de/fixture-ring: corner "turn-16": trap must keep the turn tokens "" (got "T3")'],
    ["lost proper name", (t) => { t.character = "Schnelle Strecke mit einer Parabelkurve."; }, 'de/fixture-ring: character must keep "Parabolica"'],
    ["changed number of a numbered corner", (_, c) => { c[1].trap = "Blockierende Räder vor Kurve 1"; }, 'de/fixture-ring: corner "turn-1": trap must keep "Turn 16"'],
    ["id of another guide", (t) => { t.id = "monza"; }, 'de/fixture-ring: id "monza" does not match the guide'],
    ["locale of another folder", (t) => { t.locale = "fr"; }, 'de/fixture-ring: locale "fr" does not match the folder'],
    ["field that belongs to the English file", (t) => { t.priorityCorners = []; }, 'de/fixture-ring: field "priorityCorners" is not allowed'],
    ["unknown corner field", (_, c) => { c[2].note = "x"; }, 'de/fixture-ring: corner "turn-16": field "note" is not allowed'],
    ["corners that are not a list", (t) => { t.corners = {}; }, "de/fixture-ring: corners must be an array"],
  ];

  test.each(cases)("%s is reported and the whole guide stays English", (_name, change, issue) => {
    const translation = structuredClone(german()) as unknown as Record<string, unknown>;
    change(translation, translation.corners as Corner[]);
    expect(trackGuideTranslationIssues(english(), translation, "de")).toContain(issue);
    expect(localize(translation)).toEqual({ locale: "en", guide: english() });
  });

  test.each([[null], [true], [3], ["text"], [[]]])("%p instead of a guide is reported", (value) => {
    expect(trackGuideTranslationIssues(english(), value, "de")).toEqual(["de/fixture-ring: not an object"]);
  });

  test.each([
    ["part of a decimal", "scharfe Rechtskurve nach der 1,475 km langen Geraden"],
    ["a distance", "scharfe Rechtskurve 1 km nach der Geraden"],
    ["a percentage", "scharfe Rechtskurve mit 1 % Gefälle"],
  ])("a turn number is not kept by %s", (_case, text) => {
    const base = english();
    base.corners[1].type = "sharp right after the 1.475km straight (Turn 1)";
    const translation = german();
    translation.corners[1].type = `${text} (Kurve 2)`;
    expect(trackGuideTranslationIssues(base, translation, "de")).toEqual(['de/fixture-ring: corner "turn-1": type must keep "Turn 1"']);
    translation.corners[1].type = `${text} (Kurve 1)`;
    expect(trackGuideTranslationIssues(base, translation, "de")).toEqual([]);
  });

  test("Turn 16 in the text does not count as a mention of Turn 1", () => {
    expect(trackGuideTranslationIssues(english(), german(), "de")).toEqual([]);
  });
});

test("a slug that points into a language folder is not a guide", () => {
  expect(loadTrackGuide("spa")?.locale).toBe("en");
  expect(loadTrackGuide("de/spa")).toBeNull();
});

describe("shipped translations", () => {
  const folders = readdirSync(GUIDES_DIR, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  const slugs = listTrackGuideSlugs();

  test("every folder is a supported language other than English", () => {
    const supported: string[] = LOCALE_CODES.filter((code) => code !== "en");
    expect(folders.filter((folder) => !supported.includes(folder))).toEqual([]);
  });

  test("every file translates an existing guide and follows all rules", () => {
    const issues = folders.flatMap((folder) => readdirSync(join(GUIDES_DIR, folder)).flatMap((file) => fileIssues(folder as LocaleCode, file)));
    expect(issues).toEqual([]);
  });

  test.each(COMPLETE_LOCALES)("%s has every guide", (locale) => {
    expect(slugs.length).toBeGreaterThan(0);
    expect(slugs.filter((slug) => loadLocalizedTrackGuide(loadTrackGuide(slug)!, locale).locale !== locale)).toEqual([]);
  });

  function fileIssues(locale: LocaleCode, file: string): string[] {
    const slug = file.replace(/\.json$/, "");
    if (slug === file || !slugs.includes(slug)) return [`${locale}/${file}: no English guide`];
    try {
      const raw: unknown = JSON.parse(readFileSync(join(GUIDES_DIR, locale, file), "utf-8"));
      return trackGuideTranslationIssues(loadTrackGuide(slug)!, raw, locale);
    } catch (error) {
      return [`${locale}/${file}: ${String(error)}`];
    }
  }
});
