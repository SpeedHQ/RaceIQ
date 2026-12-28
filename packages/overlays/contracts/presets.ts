import { isRecord, parseOverlayLayoutLenient, parseOverlayLayoutStrict, type OverlayLayoutV1 } from "./layout";

export const MAX_OVERLAY_PRESETS_PER_GAME = 16;
export const OVERLAY_PRESET_NAME_MAX_LENGTH = 40;

export interface OverlayPresetV1 {
  id: string;
  gameId: string;
  name: string;
  layout: OverlayLayoutV1;
  /** ISO 8601 instant of the last save. */
  updatedAt: string;
}

export interface OverlayPresetInput {
  name: string;
  layout: OverlayLayoutV1;
}

export interface OverlayPresetList {
  presets: OverlayPresetV1[];
}

/** Trimmed name, or null when empty or longer than the limit. */
export function normalizeOverlayPresetName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name.length > 0 && name.length <= OVERLAY_PRESET_NAME_MAX_LENGTH ? name : null;
}

export function overlayPresetNamesEqual(a: string, b: string): boolean {
  return a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;
}

export function compareOverlayPresets(a: OverlayPresetV1, b: OverlayPresetV1): number {
  return a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id);
}

/** Write path: the request body of `PUT /api/overlays/presets/:id`. */
export function parseOverlayPresetInputStrict(value: unknown): OverlayPresetInput | null {
  if (!isRecord(value)) return null;
  const name = normalizeOverlayPresetName(value.name);
  const layout = parseOverlayLayoutStrict(value.layout);
  return name && layout ? { name, layout } : null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function isParseableInstant(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function parseStoredPreset(raw: unknown): OverlayPresetV1 | null {
  if (!isRecord(raw)) return null;
  const { id, gameId, updatedAt } = raw;
  const name = normalizeOverlayPresetName(raw.name);
  if (!isNonEmptyString(id) || !isNonEmptyString(gameId) || !name || !isParseableInstant(updatedAt)) return null;
  if (!isRecord(raw.layout) || raw.layout.version !== 1) return null;
  return { id, gameId, name, layout: parseOverlayLayoutLenient(raw.layout), updatedAt };
}

/** Read path for the stored array: drops unusable entries and duplicate ids, never throws. */
export function parseOverlayPresetsLenient(value: unknown): OverlayPresetV1[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const presets: OverlayPresetV1[] = [];
  for (const raw of value) {
    const preset = parseStoredPreset(raw);
    if (!preset || seen.has(preset.id)) continue;
    seen.add(preset.id);
    presets.push(preset);
  }
  return presets;
}
