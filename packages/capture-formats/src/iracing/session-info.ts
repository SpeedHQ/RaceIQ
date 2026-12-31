import { getIRacingCarClassName } from "@raceiq/game-iracing-metadata/racing/cars/iracing-classes";
import type { IRacingSessionSnapshot } from "./source-frame";

export interface IRacingDriverSnapshot {
  carIndex: number;
  userId?: number;
  displayName?: string;
  carClassId?: number;
  carClassShortName?: string;
  isSpectator?: boolean;
  carIsPaceCar?: boolean;
}

const optionalNumber = (value: string | undefined): number | undefined => {
  const parsed = value === undefined ? Number.NaN : Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

const optionalBoolean = (value: string | undefined): boolean | undefined => {
  if (value === undefined) return undefined;
  if (["1", "true", "yes"].includes(value.toLowerCase())) return true;
  if (["0", "false", "no"].includes(value.toLowerCase())) return false;
  return undefined;
};
function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === `"` && last === `"`) || (first === `'` && last === `'`)) {
      return trimmed.slice(1, -1).replace(/\\"/g, `"`).replace(/''/g, `'`);
    }
  }
  return trimmed;
}

function findScalar(lines: readonly string[], key: string): string | undefined {
  const pattern = new RegExp(`^\\s*${key}:\\s*(.*?)\\s*$`);
  for (const line of lines) {
    const match = line.match(pattern);
    if (match && match[1] !== "") return unquote(match[1]);
  }
  return undefined;
}

function toNumber(value: string | undefined, fallback = 0): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function parseIRacingFuelCapacity(
  yaml: string,
): number | undefined {
  const lines = yaml.replace(/\r\n/g, "\n").split("\n");
  const capacity = toNumber(
    findScalar(lines, "DriverCarFuelMaxLtr"),
    Number.NaN,
  );
  if (!Number.isFinite(capacity) || capacity <= 0) return undefined;
  return capacity * parseMaxFuelFraction(findScalar(lines, "DriverCarMaxFuelPct"));
}

// iRacing writes this limit as a 0-1 fraction even when it adds a "%" suffix.
function parseMaxFuelFraction(value: string | undefined): number {
  const fraction = toNumber(value?.replace(/\s*%$/, ""), 1);
  return fraction > 0 && fraction <= 1 ? fraction : 1;
}

function parseIncidentLimit(value: string | undefined): number | undefined {
  const match = value?.match(/^(\d+)\s*x?$/i);
  const limit = match ? Number(match[1]) : 0;
  return limit > 0 ? limit : undefined;
}

function parseTrackLengthM(value: string | undefined): number {
  if (!value) return 0;
  const match = value.match(/(-?\d+(?:\.\d+)?)\s*(km|m|mi|ft)?/i);
  if (!match) return 0;
  const amount = Number(match[1]);
  switch ((match[2] ?? "m").toLowerCase()) {
    case "km":
      return amount * 1000;
    case "mi":
      return amount * 1609.344;
    case "ft":
      return amount * 0.3048;
    default:
      return amount;
  }
}

function parseSectorStarts(lines: readonly string[]): number[] | undefined {
  let inSplitTimeInfo = false;
  let sectionIndent = -1;
  const starts: number[] = [];

  for (const line of lines) {
    if (!inSplitTimeInfo) {
      const match = line.match(/^(\s*)SplitTimeInfo:\s*$/);
      if (match) {
        inSplitTimeInfo = true;
        sectionIndent = match[1].length;
      }
      continue;
    }

    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (indent <= sectionIndent) break;

    const match = line.match(/^\s*SectorStartPct:\s*(-?\d+(?:\.\d+)?)\s*$/);
    if (!match) continue;
    const value = Number(match[1]);
    if (Number.isFinite(value) && value >= 0 && value < 1) starts.push(value);
  }

  const unique = [...new Set(starts)].sort((a, b) => a - b);
  return unique.length >= 2 ? unique : undefined;
}

function parseDrivers(lines: readonly string[]): Array<Record<string, string>> {
  const drivers: Array<Record<string, string>> = [];
  let inDrivers = false;
  let driversIndent = -1;
  let current: Record<string, string> | null = null;

  for (const line of lines) {
    if (!inDrivers) {
      const match = line.match(/^(\s*)Drivers:\s*$/);
      if (match) {
        inDrivers = true;
        driversIndent = match[1].length;
      }
      continue;
    }

    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;

    const listMatch = line.match(/^\s*-\s+([A-Za-z0-9_]+):\s*(.*?)\s*$/);
    // iRacing's emitter uses YAML's indentationless sequence form, so the
    // "- CarIdx" row may align with the "Drivers:" key itself.
    if (listMatch && indent >= driversIndent) {
      current = {};
      drivers.push(current);
      current[listMatch[1]] = unquote(listMatch[2]);
      continue;
    }

    if (indent <= driversIndent) break;

    const fieldMatch = line.match(/^\s+([A-Za-z0-9_]+):\s*(.*?)\s*$/);
    if (current && fieldMatch) {
      current[fieldMatch[1]] = unquote(fieldMatch[2]);
    }
  }

  return drivers;
}
export function parseIRacingDrivers(yaml: string): IRacingDriverSnapshot[] {
  const lines = yaml.replace(/\r\n/g, "\n").split("\n");
  return parseDrivers(lines)
    .map((entry): IRacingDriverSnapshot | null => {
      const carIndex = optionalNumber(entry.CarIdx);
      if (carIndex === undefined || !Number.isInteger(carIndex) || carIndex < 0) return null;
      return {
        carIndex,
        userId: optionalNumber(entry.UserID),
        displayName: entry.UserName ?? entry.AbbrevName ?? entry.Initials,
        carClassId: optionalNumber(entry.CarClassID),
        carClassShortName: entry.CarClassShortName,
        isSpectator: optionalBoolean(entry.IsSpectator),
        carIsPaceCar: optionalBoolean(entry.CarIsPaceCar),
      };
    })
    .filter((entry): entry is IRacingDriverSnapshot => entry !== null);
}
export function parseIRacingSessionType(yaml: string, sessionNum: number): string {
  const lines = yaml.replace(/\r\n/g, "\n").split("\n");
  let matching = false;
  for (const line of lines) {
    const session = line.match(/^\s*-\s*SessionNum:\s*(-?\d+)/);
    if (session) {
      matching = Number(session[1]) === sessionNum;
      continue;
    }
    if (matching) {
      const type = line.match(/^\s*SessionType:\s*(?:"([^"]*)"|'([^']*)'|(.+?))\s*$/);
      if (type) return (type[1] ?? type[2] ?? type[3] ?? "unknown").trim().toLowerCase().replace(/\s+/g, "_");
    }
  }
  return "unknown";
}

/** Current iRacing driver identity from native SessionInfo, matched by active DriverCarIdx. */
export function parseIRacingDriverUserId(yaml: string): string | null {
  const lines = yaml.split(/\r?\n/);
  const driverCarIdx = toNumber(findScalar(lines, "DriverCarIdx"), -1);
  if (!Number.isInteger(driverCarIdx) || driverCarIdx < 0) return null;
  const driver = parseDrivers(lines).find(
    (entry) => toNumber(entry.CarIdx, -2) === driverCarIdx,
  );
  const userId = driver?.UserID;
  return userId && /^\d+$/.test(userId) && Number(userId) > 0 ? userId : null;
}

export function parseIRacingSessionInfo(
  yaml: string,
  sessionNumOverride?: number,
): IRacingSessionSnapshot {
  const lines = yaml.split(/\r?\n/);
  const driverCarIdx = toNumber(findScalar(lines, "DriverCarIdx"), -1);
  const driver = parseDrivers(lines).find(
    (entry) => toNumber(entry.CarIdx, -2) === driverCarIdx,
  );
  const carClassId = toNumber(driver?.CarClassID, -1);
  const trackName =
    findScalar(lines, "TrackDisplayName") ??
    findScalar(lines, "TrackDisplayShortName") ??
    findScalar(lines, "TrackName") ??
    "Unknown iRacing track";

  return {
    sessionId: toNumber(findScalar(lines, "SessionID"), 0),
    subSessionId: toNumber(findScalar(lines, "SubSessionID"), 0),
    sessionNum: sessionNumOverride ?? 0,
    driverCarIdx,
    trackId: toNumber(findScalar(lines, "TrackID"), -1),
    trackName,
    trackLengthM: parseTrackLengthM(findScalar(lines, "TrackLength")),
    sectorStarts: parseSectorStarts(lines),
    carId: toNumber(driver?.CarID, -1),
    carName:
      driver?.CarScreenName ??
      driver?.CarScreenNameShort ??
      driver?.CarPath ??
      "Unknown iRacing car",
    carClassId,
    carClassName: driver?.CarClassShortName ?? getIRacingCarClassName(carClassId) ?? "Unknown class",
    engineIdleRpm: toNumber(findScalar(lines, "DriverCarIdleRPM"), 0),
    engineRedlineRpm: toNumber(findScalar(lines, "DriverCarRedLine"), 0),
    engineCylinderCount: toNumber(findScalar(lines, "DriverCarEngCylinderCount"), 0),
  };
}

/** Extract numeric geographic track origin values retained verbatim in v3 frames. */
export function parseIRacingTrackGeography(
  yaml: string,
): Readonly<Record<string, number>> {
  const lines = yaml.split(/\r?\n/);
  const fields = [
    ["TrackLatitude", "SessionInfo.WeekendInfo.TrackLatitude"],
    ["TrackLongitude", "SessionInfo.WeekendInfo.TrackLongitude"],
    ["TrackAltitude", "SessionInfo.WeekendInfo.TrackAltitude"],
  ] as const;
  const result: Record<string, number> = {};
  for (const [field, sourcePath] of fields) {
    // iRacing writes track latitude/longitude in degrees with a misleading "m" suffix.
    const raw = findScalar(lines, field);
    const match = raw?.match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:\s+(?:m|deg))?$/i);
    if (!match) continue;
    const value = Number(match[1]);
    if (Number.isFinite(value)) result[sourcePath] = value;
  }
  return result;
}

interface YamlEntry {
  readonly fields: Record<string, string>;
}

const YAML_FIELD = /^(\w+):\s*(.*)$/;

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/** Non-blank lines nested under the top-level `section:` key. */
function sectionLines(lines: readonly string[], section: string): string[] {
  const start = lines.findIndex((line) => line.trimEnd() === `${section}:`);
  if (start < 0) return [];
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === "") continue;
    if (indentOf(line) === 0) break;
    body.push(line);
  }
  return body;
}

/** Lines of the `list:` sequence, which ends at the first sibling key or shallower line. */
function listLines(body: readonly string[], list: string): string[] {
  const start = body.findIndex((line) => line.trim() === `${list}:`);
  if (start < 0) return [];
  const listIndent = indentOf(body[start]);
  const items: string[] = [];
  for (const line of body.slice(start + 1)) {
    const indent = indentOf(line);
    const isItem = line.trimStart().startsWith("- ");
    if (indent < listIndent || (indent === listIndent && !isItem)) break;
    items.push(line);
  }
  return items;
}

function addYamlField(entry: YamlEntry, text: string): void {
  const match = text.match(YAML_FIELD);
  if (match) entry.fields[match[1]] = unquote(match[2]);
}

/**
 * Read a top-level `section` > `list` sequence (iRacing's indentationless `- `
 * form) into entries of their direct scalar fields only.
 */
function readYamlList(lines: readonly string[], section: string, list: string): YamlEntry[] {
  const entries: YamlEntry[] = [];
  let itemIndent = -1;
  for (const line of listLines(sectionLines(lines, section), list)) {
    const indent = indentOf(line);
    const text = line.trim();
    if (text.startsWith("- ") && (itemIndent < 0 || indent === itemIndent)) {
      itemIndent = indent;
      const entry: YamlEntry = { fields: {} };
      entries.push(entry);
      addYamlField(entry, text.slice(2));
    } else if (entries.length > 0 && indent === itemIndent + 2) {
      addYamlField(entries[entries.length - 1], text);
    }
  }
  return entries;
}

/**
 * Session-info channels the live schema reads, as flat native-value keys.
 * `Drivers[]` is a list in driver order whose entries carry their own `CarIdx`,
 * so each array is re-indexed by CarIdx to align with the `CarIdx*` telemetry
 * arrays. Unoccupied indices hold "", false, and 0.
 */
export type IRacingLiveSessionChannels = Readonly<Record<string, number | string | string[] | boolean[] | number[]>>;

export function parseIRacingLiveSessionChannels(
  yaml: string,
  sessionNum: number,
): Readonly<Record<string, number | string | string[] | boolean[] | number[]>> {
  const lines = yaml.split(/\r?\n/);
  const result: Record<string, number | string | string[] | boolean[] | number[]> = {};
  const drivers = readYamlList(lines, "DriverInfo", "Drivers")
    .map((entry) => ({ entry, carIdx: Number(entry.fields.CarIdx) }))
    .filter(({ entry, carIdx }) => entry.fields.CarIdx !== undefined && Number.isInteger(carIdx) && carIdx >= 0 && carIdx < 64);
  if (drivers.length > 0) {
    const count = Math.max(...drivers.map(({ carIdx }) => carIdx)) + 1;
    const names: string[] = new Array(count).fill("");
    const paceCar: boolean[] = new Array(count).fill(false);
    const classLap: number[] = new Array(count).fill(0);
    for (const { entry, carIdx } of drivers) {
      names[carIdx] = entry.fields.UserName ?? "";
      paceCar[carIdx] = entry.fields.CarIsPaceCar === "1";
      classLap[carIdx] = toNumber(entry.fields.CarClassEstLapTime, 0);
    }
    result["SessionInfo.DriverInfo.Drivers[].UserName"] = names;
    result["SessionInfo.DriverInfo.Drivers[].CarIsPaceCar"] = paceCar;
    result["SessionInfo.DriverInfo.Drivers[].CarClassEstLapTime"] = classLap;
  }
  const incidentLimit = parseIncidentLimit(findScalar(sectionLines(lines, "WeekendInfo"), "IncidentLimit"));
  if (incidentLimit !== undefined) {
    result["SessionInfo.WeekendInfo.WeekendOptions.IncidentLimit"] = incidentLimit;
  }
  const session = readYamlList(lines, "SessionInfo", "Sessions").find(
    (entry) => Number(entry.fields.SessionNum) === sessionNum,
  );
  if (session?.fields.SessionType) {
    result["SessionInfo.SessionInfo.Sessions[].SessionType"] = session.fields.SessionType;
  }
  return result;
}

/** Every car setup value, keyed `SessionInfo.CarSetup.<path>` like the catalog sources. */
export function parseIRacingCarSetup(yaml: string): Readonly<Record<string, number | string>> {
  const values: Record<string, number | string> = {};
  const parents: { indent: number; key: string }[] = [];
  for (const line of sectionLines(yaml.split(/\r?\n/), "CarSetup")) {
    const match = line.trim().match(YAML_FIELD);
    if (!match) continue;
    const indent = indentOf(line);
    while (parents.length > 0 && parents[parents.length - 1].indent >= indent) parents.pop();
    const key = match[1];
    const text = unquote(match[2]);
    if (text === "") parents.push({ indent, key });
    else values[["SessionInfo.CarSetup", ...parents.map((parent) => parent.key), key].join(".")] = text;
  }
  return values;
}
