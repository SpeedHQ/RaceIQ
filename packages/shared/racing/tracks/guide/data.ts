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
import { sharedTracksDir } from "../../../platform/runtime/game-catalog";
import type { LocaleCode } from "../../../platform/i18n/locales";
import type { TrackGuideCornerFile, TrackGuideFile, TrackGuideTranslationFile } from "./types";
import { str, validateTrackGuide } from "./validate";

/** English guides. One file per layout slug, id === filename stem. */
const GUIDES_DIR = resolve(SHARED_DIR, "tracks", "guides");

interface LocalizedTrackGuide {
  locale: LocaleCode;
  guide: TrackGuideFile;
}

/** Keyed by folder and slug. Permanent — a game's data never changes while running. */
const guideCache = new Map<string, TrackGuideFile | null>();

/** Keyed by folder, locale and slug. */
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

/** The guides folder that owns `slug` for a game; without a game, the built-in one. */
function guidesDir(slug: string, gameId: string | undefined): string {
  return resolve(sharedTracksDir(slug, gameId), "guides");
}

/**
 * Load one English guide, from the installed data of `gameId` when it has the track.
 *
 * Returns null when the slug ships no guide — the common case, most layouts
 * have none. Throws when a guide exists but is malformed: this is committed
 * data validated in CI, so a bad file is a build bug, not a runtime condition
 * to degrade around.
 */
export function loadTrackGuide(slug: string, gameId?: string): TrackGuideFile | null {
  // A slug can be a name the model typed; "de/spa" must not open a translation.
  if (!/^[a-z0-9-]+$/.test(slug)) return null;
  const file = resolve(guidesDir(slug, gameId), `${slug}.json`);
  const hit = guideCache.get(file);
  if (hit !== undefined) return hit;

  const text = readText(file);
  const guide = text === null ? null : validateTrackGuide(JSON.parse(text), slug);
  // Typed names that match nothing are not kept, so they cannot grow the cache.
  if (guide || listTrackGuideSlugs().includes(slug)) guideCache.set(file, guide);
  return guide;
}

/** The guide in `locale` when a valid translation ships, otherwise the English guide. */
export function loadLocalizedTrackGuide(base: TrackGuideFile, locale: LocaleCode, gameId?: string): LocalizedTrackGuide {
  if (locale === "en") return { locale, guide: base };
  const file = resolve(guidesDir(base.id, gameId), locale, `${base.id}.json`);
  const hit = translationCache.get(file);
  if (hit) return hit;

  const localized = localizeTrackGuide(base, readText(file), locale);
  translationCache.set(file, localized);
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
