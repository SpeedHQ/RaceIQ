/**
 * Loader for the authored expert track guides in packages/shared/data/tracks/guides/.
 *
 * Uses the same platform/runtime/data-paths SHARED_DIR resolution as track storage, so
 * compiled binaries read guides from data/ next to the executable. The
 * permanent caches include negative lookups.
 *
 * Translations live in guides/<locale>/ and are for display only. They load
 * through a separate function so that AI prompts, which use loadTrackGuide,
 * always get the English guide.
 */
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { SHARED_DIR } from "../../../platform/runtime/data-paths";
import type { LocaleCode } from "../../../platform/i18n/locales";
import type { TrackGuideCornerFile, TrackGuideFile, TrackGuideTranslationFile } from "./types";

/** English guides. One file per layout slug, id === filename stem. */
const GUIDES_DIR = resolve(SHARED_DIR, "tracks", "guides");

interface LocalizedTrackGuide {
  locale: LocaleCode;
  guide: TrackGuideFile;
}

/** Keyed by slug. Permanent — guides are read-only bundled data. */
const guideCache = new Map<string, TrackGuideFile | null>();

/** Keyed `${locale}:${slug}`. */
const translationCache = new Map<string, LocalizedTrackGuide>();

let slugCache: string[] | null = null;

/**
 * Every slug that ships a guide, lexicographic.
 *
 * Note this is *not* the old declaration order of the `guides` array it
 * replaced. Every consumer is set-membership, so the reorder is invisible —
 * but a new consumer must not assume the order means anything.
 */
export function listTrackGuideSlugs(): string[] {
  if (slugCache) return slugCache;
  let names: string[];
  try {
    names = readdirSync(GUIDES_DIR);
  } catch {
    names = [];
  }
  slugCache = names
    .filter((n) => n.endsWith(".json"))
    .map((n) => n.slice(0, -".json".length))
    .sort();
  return slugCache;
}

/**
 * Load one English guide.
 *
 * Returns null when the slug ships no guide — the common case, most layouts
 * have none. Throws when a guide exists but is malformed: this is committed
 * data validated in CI, so a bad file is a build bug, not a runtime condition
 * to degrade around.
 */
export function loadTrackGuide(slug: string): TrackGuideFile | null {
  const hit = guideCache.get(slug);
  if (hit !== undefined) return hit;
  // A slug can be a name the model typed; "de/spa" must not open a translation.
  if (!listTrackGuideSlugs().includes(slug)) return null;

  const text = readText(resolve(GUIDES_DIR, `${slug}.json`));
  const guide = text === null ? null : validateTrackGuide(JSON.parse(text), slug);
  guideCache.set(slug, guide);
  return guide;
}

/** The guide in `locale` when a valid translation ships, otherwise the English guide. */
export function loadLocalizedTrackGuide(base: TrackGuideFile, locale: LocaleCode): LocalizedTrackGuide {
  if (locale === "en") return { locale, guide: base };
  const cacheKey = `${locale}:${base.id}`;
  const hit = translationCache.get(cacheKey);
  if (hit) return hit;

  const localized = localizeTrackGuide(base, readText(resolve(GUIDES_DIR, locale, `${base.id}.json`)), locale);
  translationCache.set(cacheKey, localized);
  return localized;
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return null; // absent is normal — most layouts ship no guide, most locales no translation
  }
}

function parseTranslation(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Put a translation's prose on the English guide. `text` is the translation
 * file's content, or null when there is no file.
 *
 * All or nothing: a missing or invalid translation gives the whole English
 * guide, never a mix of two languages. Names, numbers and `priorityCorners`
 * always come from `base`, which is shared with the prompt builders.
 */
export function localizeTrackGuide(base: TrackGuideFile, text: string | null, locale: LocaleCode): LocalizedTrackGuide {
  const raw = text === null ? null : parseTranslation(text);
  if (trackGuideTranslationIssues(base, raw, locale).length > 0) return { locale: "en", guide: base };
  const translation = raw as TrackGuideTranslationFile;
  const byKey = new Map(translation.corners.map((corner) => [corner.key, corner]));
  return {
    locale,
    guide: {
      ...base,
      character: translation.character,
      corners: base.corners.map((corner) => {
        const { type, technique, trap } = byKey.get(corner.key)!;
        return { ...corner, type, technique, trap };
      }),
    },
  };
}

type Report = (message: string) => void;

const TRANSLATION_FIELDS = new Set(["id", "locale", "character", "corners"]);
const CORNER_FIELDS = new Set(["key", "name", "numbers", "type", "technique", "trap"]);

/** Every rule a translation breaks, each naming the locale, slug and corner. Empty when it is valid. */
export function trackGuideTranslationIssues(base: TrackGuideFile, raw: unknown, locale: LocaleCode): string[] {
  const issues: string[] = [];
  const report: Report = (message) => issues.push(`${locale}/${base.id}: ${message}`);
  if (!isRecord(raw)) {
    report("not an object");
    return issues;
  }
  reportUnknownFields(raw, TRANSLATION_FIELDS, report);
  if (raw.id !== base.id) report(`id ${JSON.stringify(raw.id)} does not match the guide`);
  if (raw.locale !== locale) report(`locale ${JSON.stringify(raw.locale)} does not match the folder`);
  const names = base.corners.map((corner) => corner.name);
  reportProse("character", base.character, raw.character, names, report);
  if (Array.isArray(raw.corners)) reportCorners(base.corners, raw.corners, names, report);
  else report("corners must be an array");
  return issues;
}

function reportCorners(base: TrackGuideCornerFile[], corners: unknown[], names: string[], report: Report): void {
  const byKey = new Map<unknown, Record<string, unknown>>();
  const baseKeys = new Set<unknown>(base.map((corner) => corner.key));
  for (const [index, corner] of corners.entries()) {
    if (!isRecord(corner)) report(`corner ${index}: not an object`);
    else if (!baseKeys.has(corner.key)) report(`corner ${JSON.stringify(corner.key)}: not in the English guide`);
    else if (byKey.has(corner.key)) report(`corner ${JSON.stringify(corner.key)}: listed twice`);
    else byKey.set(corner.key, corner);
  }

  const order = [...byKey.keys()];
  const expectedOrder = base.filter((corner) => byKey.has(corner.key));
  for (const [index, corner] of expectedOrder.entries()) {
    if (order[index] !== corner.key) report(`corner "${corner.key}": out of order`);
  }

  for (const corner of base) {
    const at: Report = (message) => report(`corner "${corner.key}": ${message}`);
    const translated = byKey.get(corner.key);
    if (translated) reportCorner(corner, translated, names, at);
    else at("missing");
  }
}

function reportCorner(base: TrackGuideCornerFile, corner: Record<string, unknown>, names: string[], report: Report): void {
  reportUnknownFields(corner, CORNER_FIELDS, report);
  if (corner.name !== base.name) report(`name must stay ${JSON.stringify(base.name)}`);
  if (JSON.stringify(corner.numbers) !== JSON.stringify(base.numbers)) report(`numbers must stay ${JSON.stringify(base.numbers) ?? "absent"}`);
  for (const field of ["type", "technique", "trap"] as const) reportProse(field, base[field], corner[field], names, report);
}

function reportUnknownFields(value: Record<string, unknown>, allowed: Set<string>, report: Report): void {
  for (const field of Object.keys(value)) {
    if (!allowed.has(field)) report(`field ${JSON.stringify(field)} is not allowed`);
  }
}

function reportProse(field: string, english: string, value: unknown, names: string[], report: Report): void {
  const translated = str(value);
  if (translated === null) {
    report(`${field} is empty`);
    return;
  }
  const expected = turnTokens(english);
  const actual = turnTokens(translated);
  if (expected !== actual) report(`${field} must keep the turn tokens "${expected}" (got "${actual}")`);
  for (const name of names) {
    if (containsWord(english, name) && !keepsName(translated, name)) report(`${field} must keep ${JSON.stringify(name)}`);
  }
}

function turnTokens(text: string): string {
  return (text.match(/\bT\d+/g) ?? []).sort().join(" ");
}

/** The word "Turn" is translated in prose, so for "Turn 16" only the number must survive. */
function keepsName(translated: string, name: string): boolean {
  const turn = /^Turn (\d+(?:-\d+)?)$/.exec(name);
  return turn ? containsTurnNumber(translated, turn[1]) : containsWord(translated, name, "\\p{N}");
}

/** Whether `text` has `turn` as a number of its own, not as part of a decimal or as a distance, speed or percentage. */
function containsTurnNumber(text: string, turn: string): boolean {
  const measured = "[.,]\\d|\\s?(?:%|°|(?:km|cm|mm|m|mi|mph|ft)(?![\\p{L}\\p{N}]))";
  return new RegExp(`(?<![\\p{L}\\p{N}]|\\d[.,])${turn}(?![\\p{L}\\p{N}]|${measured})`, "u").test(text);
}

/** `notAfter` is what may not follow `word`; allow letters there to accept a grammatical suffix ("Parabolican"). */
function containsWord(text: string, word: string, notAfter = "\\p{L}\\p{N}"): boolean {
  const literal = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}])${literal}(?![${notAfter}])`, "u").test(text);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

/**
 * Assert an authored guide is well-formed, and narrow it.
 *
 * Hand-rolled rather than zod, following `validateFacts` in
 * packages/shared/racing/tracks/curation/segment-align-validate.ts — this repo validates committed track data with
 * plain code. Unlike `validateFacts` (which collects issues for a report) this
 * throws on the first problem: there is no partial-credit rendering of a guide.
 */
function validateTrackGuide(raw: unknown, slug: string): TrackGuideFile {
  const bad = (msg: string): never => {
    throw new Error(`track guide ${slug}: ${msg}`);
  };
  if (!raw || typeof raw !== "object") return bad("not an object");
  const g = raw as Record<string, unknown>;

  if (g.id !== slug) bad(`id ${JSON.stringify(g.id)} does not match filename`);
  if (g.locale !== "en") bad(`locale must be "en" (got ${JSON.stringify(g.locale)}) — translations live in guides/<locale>/`);
  if (!str(g.character)) bad("character is empty");
  if (g.sources !== undefined && !str(g.sources)) bad("sources is present but empty");
  if (g.notes !== undefined && !str(g.notes)) bad("notes is present but empty");

  if (!Array.isArray(g.corners) || g.corners.length === 0) bad("no corners");
  const corners = g.corners as unknown[];
  const keys = new Set<string>();
  for (const [i, entry] of corners.entries()) {
    const at = (m: string) => bad(`corner ${i}: ${m}`);
    if (!entry || typeof entry !== "object") at("not an object");
    const c = entry as Record<string, unknown>;
    for (const field of ["key", "name", "type", "technique", "trap"] as const) {
      if (!str(c[field])) at(`${field} is empty`);
    }
    const key = c.key as string;
    if (keys.has(key)) at(`duplicate key ${JSON.stringify(key)}`);
    keys.add(key);
    if (c.numbers !== undefined) validateNumbers(c.numbers, at);
  }

  if (!Array.isArray(g.priorityCorners)) bad("priorityCorners must be an array");
  const seen = new Set<string>();
  for (const p of g.priorityCorners as unknown[]) {
    if (typeof p !== "string" || !keys.has(p)) {
      bad(`priorityCorners entry ${JSON.stringify(p)} matches no corner key`);
      continue;
    }
    if (seen.has(p)) bad(`priorityCorners lists ${JSON.stringify(p)} twice`);
    seen.add(p);
  }

  return raw as TrackGuideFile;
}

/**
 * Turn numbers join into packages/shared/data/tracks/meta/<slug>.json, which is itself sorted
 * and dupe-free — an unsorted or duplicated list here means the anchor was
 * transcribed wrong, and would render a nonsense label like "Turn (4-2)".
 */
function validateNumbers(value: unknown, at: (m: string) => never): void {
  if (!Array.isArray(value) || value.length === 0) at("numbers is present but empty");
  const nums = value as unknown[];
  let prev = 0;
  for (const n of nums) {
    if (!Number.isInteger(n) || (n as number) < 1) at(`turn ${JSON.stringify(n)} is not a positive integer`);
    if ((n as number) === prev) at(`turn ${n} listed twice`);
    if ((n as number) < prev) at(`turn ${n} out of order`);
    prev = n as number;
  }
}
