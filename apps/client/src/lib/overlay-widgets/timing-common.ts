import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";

export type WidgetStatus = "live" | "waiting" | "unsupported" | "stale" | "disconnected";

export const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
export const isPositiveInteger = (value: unknown): value is number => isFiniteNumber(value) && Number.isInteger(value) && value > 0;

/** True when the schema defines the channel and its mapping is not `unavailable`. */
export function hasSemantic(schema: LiveTelemetrySchemaMessageV1, semanticId: string): boolean {
  const definition = schema.definitions.find((item) => item.semanticId === semanticId);
  return !!definition && (definition.mappingStatus as string) !== "unavailable";
}

/** Reads a fresh, resolved value; undefined when absent, stale, or flagged by the resolver. */
export function readSemantic(schema: LiveTelemetrySchemaMessageV1, frame: LiveTelemetryFrameMessageV1, semanticId: string): unknown {
  if (frame.schemaId !== schema.schemaId) return undefined;
  const index = schema.definitions.findIndex((item) => item.semanticId === semanticId);
  if (index < 0 || (schema.definitions[index].mappingStatus as string) === "unavailable") return undefined;
  if (frame.states?.[index] || frame.freshness?.[index]) return undefined;
  const value = frame.values[index];
  return value === null ? undefined : value;
}

/** Converts a seconds-or-milliseconds channel to seconds using its declared unit; undefined for any other unit. */
export function readSeconds(schema: LiveTelemetrySchemaMessageV1, frame: LiveTelemetryFrameMessageV1, semanticId: string): number | undefined {
  const value = readSemantic(schema, frame, semanticId);
  if (!isFiniteNumber(value)) return undefined;
  return secondsFromUnit(schema.definitions.find((item) => item.semanticId === semanticId)?.unit, value);
}

export function secondsFromUnit(unit: string | null | undefined, value: number): number | undefined {
  const normalized = unit?.trim().toLowerCase();
  if (normalized === "s") return value;
  if (normalized === "ms") return value / 1000;
  return undefined;
}

const pad = (value: number, width: number) => String(value).padStart(width, "0");

/** m:ss.mmm; undefined or non-positive input yields an em dash. */
export function formatLapTime(seconds: number | undefined): string {
  if (!isFiniteNumber(seconds) || seconds <= 0) return "—";
  const totalMs = Math.round(seconds * 1000);
  const minutes = Math.floor(totalMs / 60000);
  const rest = totalMs - minutes * 60000;
  return `${minutes}:${pad(Math.floor(rest / 1000), 2)}.${pad(rest % 1000, 3)}`;
}

/** Signed seconds with three decimals, e.g. +0.123 / -1.250 / 0.000. */
export function formatSignedSeconds(seconds: number | undefined): string {
  if (!isFiniteNumber(seconds)) return "—";
  const rounded = Math.round(seconds * 1000) / 1000;
  if (rounded === 0) return "0.000";
  return `${rounded > 0 ? "+" : "-"}${Math.abs(rounded).toFixed(3)}`;
}

/** h:mm:ss or m:ss countdown clock. */
export function formatClock(seconds: number | undefined): string {
  if (!isFiniteNumber(seconds) || seconds < 0) return "—";
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  return hours > 0 ? `${hours}:${pad(minutes, 2)}:${pad(secs, 2)}` : `${minutes}:${pad(secs, 2)}`;
}
