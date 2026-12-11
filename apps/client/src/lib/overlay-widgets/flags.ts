import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { hasSemantic, isFiniteNumber, readSemantic } from "./timing-common";

/** Flags the widget can show, highest priority first. */
export const FLAG_PRIORITY = [
  "red", "black", "disqualify", "black_white", "orange_circle", "repair", "safety_car", "virtual_safety_car", "formation_lap",
  "yellow", "debris", "caution", "red_yellow_stripes", "blue", "penalty", "one_lap_to_green", "white", "checkered", "green",
] as const;
export type FlagId = (typeof FLAG_PRIORITY)[number];

/** ACC and AC Evo publish `race.flag-status` as the source's text name. */
const TEXT_FLAGS: Readonly<Record<string, FlagId>> = {
  green: "green",
  yellow: "yellow",
  red: "red",
  blue: "blue",
  white: "white",
  black: "black",
  black_white: "black_white",
  checkered: "checkered",
  penalty: "penalty",
  orange_circle: "orange_circle",
  red_yellow_stripes: "red_yellow_stripes",
};

/** F1 25 `CarStatus.vehicleFIAFlags`: -1 unknown, 0 none, 1 green, 2 blue, 3 yellow. */
const F1_FIA_FLAGS: Readonly<Record<number, FlagId>> = { 1: "green", 2: "blue", 3: "yellow" };
/** F1 25 `Session.safetyCarStatus`: 0 none, 1 full, 2 virtual, 3 formation lap. */
const F1_SAFETY_CAR: Readonly<Record<number, FlagId>> = { 1: "safety_car", 2: "virtual_safety_car", 3: "formation_lap" };

/** iRacing `irsdk_Flags` bits shown by the widget. */
export const IRSDK_FLAG_BITS: ReadonlyArray<readonly [number, FlagId]> = [
  [0x00000001, "checkered"],
  [0x00000002, "white"],
  [0x00000004, "green"],
  [0x00000008, "yellow"],
  [0x00000010, "red"],
  [0x00000020, "blue"],
  [0x00000040, "debris"],
  [0x00000100, "yellow"], // yellowWaving
  [0x00000200, "one_lap_to_green"],
  [0x00004000, "caution"],
  [0x00008000, "caution"], // cautionWaving
  [0x00010000, "black"],
  [0x00020000, "disqualify"],
  [0x00100000, "repair"],
];

export type FlagsProjection =
  | { state: "unsupported" }
  | { state: "live"; flags: readonly FlagId[] | undefined };

const byPriority = (flags: Iterable<FlagId>): FlagId[] => {
  const present = new Set(flags);
  return FLAG_PRIORITY.filter((flag) => present.has(flag));
};

export function decodeTextFlag(value: unknown): FlagId[] | undefined {
  if (typeof value !== "string") return undefined;
  const key = value.trim().toLowerCase();
  if (key === "none" || key === "") return [];
  const flag = TEXT_FLAGS[key];
  return flag ? [flag] : undefined;
}

export function decodeF1Flags(fia: unknown, safetyCar: unknown): FlagId[] | undefined {
  const flags: FlagId[] = [];
  let known = false;
  if (isFiniteNumber(fia)) {
    known = true;
    const flag = F1_FIA_FLAGS[fia];
    if (flag) flags.push(flag);
  }
  if (isFiniteNumber(safetyCar)) {
    known = true;
    const flag = F1_SAFETY_CAR[safetyCar];
    if (flag) flags.push(flag);
  }
  return known ? byPriority(flags) : undefined;
}

export function decodeIracingSessionFlags(value: unknown): FlagId[] | undefined {
  if (!isFiniteNumber(value) || value < 0) return undefined;
  const bits = Math.floor(value) % 0x100000000;
  const flags: FlagId[] = [];
  for (const [bit, flag] of IRSDK_FLAG_BITS) {
    if (Math.floor(bits / bit) % 2 === 1) flags.push(flag);
  }
  return byPriority(flags);
}

export function projectFlags(schema: LiveTelemetrySchemaMessageV1, frame: LiveTelemetryFrameMessageV1): FlagsProjection {
  const text = hasSemantic(schema, "race.flag-status");
  const fia = hasSemantic(schema, "diagnostics.vehicle-fia-flags");
  const safetyCar = hasSemantic(schema, "race.safety-car-status");
  const session = hasSemantic(schema, "session.session-flags");
  if (!text && !fia && !safetyCar && !session) return { state: "unsupported" };
  if (text) return { state: "live", flags: decodeTextFlag(readSemantic(schema, frame, "race.flag-status")) };
  if (fia || safetyCar) {
    return {
      state: "live",
      flags: decodeF1Flags(
        fia ? readSemantic(schema, frame, "diagnostics.vehicle-fia-flags") : undefined,
        safetyCar ? readSemantic(schema, frame, "race.safety-car-status") : undefined,
      ),
    };
  }
  return { state: "live", flags: decodeIracingSessionFlags(readSemantic(schema, frame, "session.session-flags")) };
}
