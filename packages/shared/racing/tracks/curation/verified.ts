/**
 * Human-verification ledger for track data.
 *
 * Curated ≠ correct. A roster can be hand-authored and still wrong, and the
 * per-game geometry the app renders can be plain bad (f1-2025 segments are known
 * inaccurate). "Verified" means a human compared the data against a real
 * turn-by-turn guide / circuit map — or, for FM segments, the committed render in
 * `packages/test-fixtures/e2e/output/track-segments/<slug>-fm-2023.svg` — and signed it off.
 *
 * Entries are keyed by the **path of the file signed** in the pack repository:
 *   - `shared/tracks/meta/<slug>.json`                  — the shared roster.
 *   - `<gameId>/catalog/tracks/<slug>-segments.json` — that game's geometry.
 *
 * The key *is* the record of what was checked; nothing else needs to encode kind.
 *
 * Each entry pins a hash of the file it signed off. Change the file and the
 * signature goes **stale** — it stops counting as verified until a human looks
 * again and re-stamps (`bun run tracks:coverage --verify ...`). Nothing here is
 * inferred; entries only ever arrive by a person adding them.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gameCatalogDir, SHARED_DIR } from "../../../platform/runtime/data-paths";
import { savePackRepositoryFile } from "../storage/pack-repository";
import type { GameId } from "../../../games/ids";

const VERIFIED_FILE = resolve(SHARED_DIR, "tracks", "verified.json");

interface VerifiedEntry {
  /** Short sha256 of the file contents at sign-off. */
  hash: string;
  /** ISO date of sign-off. */
  date: string;
  /** Who signed it — a person, never a tool. */
  by?: string;
  /** What they checked it against. */
  note?: string;
}

/** File path in the pack repository → sign-off. */
type VerifiedLedger = Record<string, VerifiedEntry>;

export function loadVerified(): VerifiedLedger {
  if (!existsSync(VERIFIED_FILE)) return {};
  return JSON.parse(readFileSync(VERIFIED_FILE, "utf8")) as VerifiedLedger;
}

function saveVerified(ledger: VerifiedLedger): void {
  const sorted = Object.fromEntries(Object.entries(ledger).sort(([a], [b]) => a.localeCompare(b)));
  savePackRepositoryFile({ kind: "curation", name: "verified.json" }, `${JSON.stringify(sorted, null, 2)}\n`);
}

/** Ledger key for a verifiable file: its path in the pack repository. */
function verifiedKey(kind: "meta" | "segments", slug: string, gameId?: GameId): string {
  return kind === "meta"
    ? `shared/tracks/meta/${slug}.json`
    : `${gameId ?? ""}/catalog/tracks/${slug}-segments.json`;
}

/** Absolute path of the file a signature covers, or null if it doesn't exist. */
function verifiableFile(kind: "meta" | "segments", slug: string, gameId?: GameId): string | null {
  const p = kind === "meta" ? resolve(SHARED_DIR, "tracks", "meta", `${slug}.json`) : resolve(gameCatalogDir(gameId ?? ""), "tracks", `${slug}-segments.json`);
  return existsSync(p) ? p : null;
}

/** Short content hash used as the signature. Null when the file is missing. */
export function fileHash(path: string | null): string | null {
  if (!path || !existsSync(path)) return null;
  return createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 12);
}

export type VerifyState = "verified" | "stale" | "unverified";

/** Compare a ledger entry against the file it signed. */
export function verifyState(
  ledger: VerifiedLedger,
  kind: "meta" | "segments",
  slug: string,
  gameId?: GameId,
): VerifyState {
  const entry = ledger[verifiedKey(kind, slug, gameId)];
  if (!entry) return "unverified";
  return entry.hash === fileHash(verifiableFile(kind, slug, gameId)) ? "verified" : "stale";
}

/** Stamp a sign-off. Throws when the target file doesn't exist. */
export function stampVerified(
  kind: "meta" | "segments",
  slug: string,
  opts: { gameId?: GameId; by?: string; note?: string; date?: string } = {},
): VerifiedEntry {
  const path = verifiableFile(kind, slug, opts.gameId);
  const hash = fileHash(path);
  if (!hash) {
    throw new Error(`no ${kind} file to verify for ${slug}${opts.gameId ? ` (${opts.gameId})` : ""}`);
  }
  const entry: VerifiedEntry = {
    hash,
    date: opts.date ?? new Date().toISOString().slice(0, 10),
    ...(opts.by ? { by: opts.by } : {}),
    ...(opts.note ? { note: opts.note } : {}),
  };
  const ledger = loadVerified();
  ledger[verifiedKey(kind, slug, opts.gameId)] = entry;
  saveVerified(ledger);
  return entry;
}
