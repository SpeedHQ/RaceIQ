import type { TrackGuideFile } from "./types";

export function str(v: unknown): string | null {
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
export function validateTrackGuide(raw: unknown, slug: string): TrackGuideFile {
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
