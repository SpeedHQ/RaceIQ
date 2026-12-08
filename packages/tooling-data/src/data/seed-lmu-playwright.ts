import { SEED_MARKER } from "./seed-db-options";

/**
 * LMU captures the Playwright seed imports once through the production import path, so read-only
 * specs look a session up by its note label instead of uploading their own copy.
 * No label may be a prefix of another: the sessions search matches substrings of notes.
 */
export const LMU_SEED_IMPORT_KEYS = [
  "real-grid",
  "energy",
  "cadence",
  "boundary",
  "filter",
  "unavailable",
] as const;

export type LmuSeedImportKey = (typeof LMU_SEED_IMPORT_KEYS)[number];

export function lmuSeedImportLabel(key: LmuSeedImportKey): string {
  return `lmu-seed-${key}`;
}

export function lmuSeedImportNote(key: LmuSeedImportKey): string {
  return `${SEED_MARKER} ${lmuSeedImportLabel(key)}`;
}

/** Sessions that only exist so the sessions list needs a second page. */
export const SEEDED_PAGINATION_LABEL = "seeded-pagination-sessions";
export const SEEDED_PAGINATION_SESSION_COUNT = 26;
export const SEEDED_PAGINATION_NOTE = `${SEED_MARKER} ${SEEDED_PAGINATION_LABEL}`;
