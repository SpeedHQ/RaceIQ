import type { AlignedLapSet, AlignedLapTrace, WheelTrace } from "@raceiq/analysis-core/racing/laps/alignment/types";
import type { CornerLoss, LapLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { m } from "@raceiq/client-platform/messages";
import type { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import type { TelemetryModel } from "@raceiq/shared/games/types";
import type { LossMapOverlay } from "./loss-parts";

export const MAP_MODES = ["time", "speed", "line", "brake", "throttle", "grip", "balance", "fuel", "wear"] as const;
export type MapMode = (typeof MAP_MODES)[number];

export const MAP_MODE_LABELS: Record<MapMode, () => string> = {
  time: () => m.label_time(),
  speed: () => m.label_speed(),
  line: () => m.compare_map_line(),
  brake: () => m.spectate_brake(),
  throttle: () => m.spectate_throttle(),
  grip: () => m.live_grip(),
  balance: () => m.label_balance(),
  fuel: () => m.label_fuel(),
  wear: () => m.race_adherence_tires(),
};

type DifferenceMode = Exclude<MapMode, "time">;

type MapTrace = Pick<AlignedLapTrace, "speedMps" | "throttle" | "brake" | "positionX" | "positionZ" | "latG" | "longG" | "balanceDeg" | "fuel" | "tireWear">;

/** Two laps on one distance grid. Every difference is lap A minus lap B. */
export interface MapLapPair {
  a: MapTrace;
  b: MapTrace;
  stepMeters: AlignedLapSet["stepMeters"];
  loss: Pick<LapLoss, "corners" | "offsetM">;
}

export interface MapUnits {
  speed: ReturnType<typeof useUnits>["speed"];
  speedLabel: string;
  fuel: TelemetryModel["fuel"]["packetUnit"];
}

export interface MapView {
  /** Absent for time, which the map draws on its own. */
  overlay?: LossMapOverlay;
  legend: { text: string; color: string }[];
  /** What the corner labels say. */
  note: string | null;
}

interface CornerValue { value: number; color: string }

interface Difference {
  colors: string[];
  corner: (corner: CornerLoss) => CornerValue | null;
}

const BETTER = "var(--status-success)";
const LEVEL = "var(--app-text)";
const FAIR = "var(--status-warning)";
const WORSE = "var(--status-danger)";
const UNDERSTEER = "var(--telemetry-speed)";
const OVERSTEER = "var(--telemetry-ers-mode-hotlap)";

const SPEED_BAND_MPS = 2 / 3.6;
const PEDAL_WINDOW_M = 10;
const PEDAL_BAND = 0.1;
const GRIP_BAND = 0.08;
const BALANCE_BAND_DEG = 1;
const FUEL_WINDOW_M = 150;
const FUEL_BAND_L = 0.002;
const NOMINAL_TANK_L = 100;
const WEAR_BAND = 0.001;
const LINE_NEAR_M = 0.5;
const LINE_FAR_M = 1.5;
const BRAKE_MATCH_M = 80;
const LABELLED_CORNERS = 3;
const WHEELS = ["FL", "FR", "RL", "RR"] as const satisfies readonly (keyof WheelTrace<unknown>)[];

const hasReading = (values: ArrayLike<number> | null) => values != null && Array.prototype.some.call(values, (value: number) => Number.isFinite(value) && value !== 0);

const RECORDED: Record<DifferenceMode, (lap: MapTrace) => boolean> = {
  speed: (lap) => hasReading(lap.speedMps),
  line: (lap) => hasReading(lap.positionX) && hasReading(lap.positionZ),
  brake: (lap) => hasReading(lap.brake),
  throttle: (lap) => hasReading(lap.throttle),
  grip: (lap) => hasReading(lap.latG) && hasReading(lap.longG),
  balance: (lap) => hasReading(lap.balanceDeg),
  fuel: (lap) => hasReading(lap.fuel),
  wear: ({ tireWear }) => tireWear != null && WHEELS.every((wheel) => hasReading(tireWear[wheel])),
};

/** False when either lap has no readings for the mode. */
export function isMapModeRecorded(mode: MapMode, a: MapTrace, b: MapTrace): boolean {
  return mode === "time" || (RECORDED[mode](a) && RECORDED[mode](b));
}

function subtract(a: ArrayLike<number>, b: ArrayLike<number>): Float32Array {
  const out = new Float32Array(a.length);
  for (let i = 0; i < out.length; i++) out[i] = a[i]! - b[i]!;
  return out;
}

function averagedOver(values: Float32Array, reach: number): Float32Array {
  const sums = new Float64Array(values.length + 1);
  for (let i = 0; i < values.length; i++) sums[i + 1] = sums[i]! + values[i]!;
  return values.map((_, i) => {
    const from = Math.max(0, i - reach), to = Math.min(values.length, i + reach + 1);
    return (sums[to]! - sums[from]!) / (to - from);
  });
}

function gripShare({ latG, longG }: MapTrace): Float32Array {
  const combined = latG!.map((lateral, i) => Math.hypot(lateral, longG![i]!));
  const peak = combined.reduce((max, value) => (value > max ? value : max), 0);
  return combined.map((value) => value / peak);
}

const usedAround = (fuel: Float32Array, reach: number) => fuel.map((_, i) => fuel[Math.max(0, i - reach)]! - fuel[Math.min(fuel.length - 1, i + reach)]!);

function wearAdded(wear: WheelTrace<Float32Array>): Float32Array {
  const starts = WHEELS.map((wheel) => wear[wheel].find(Number.isFinite)!);
  return wear.FL.map((_, i) => WHEELS.reduce((sum, wheel, index) => sum + wear[wheel][i]! - starts[index]!, 0) / WHEELS.length);
}

function meanWithin(values: Float32Array, { startIdx, endIdx }: CornerLoss): number {
  let sum = 0, count = 0;
  for (let i = startIdx; i <= endIdx; i++) {
    if (!Number.isFinite(values[i])) continue;
    sum += values[i]!;
    count++;
  }
  return count ? sum / count : Number.NaN;
}

function widestWithin(values: Float32Array, { startIdx, endIdx }: CornerLoss): number {
  let widest = 0;
  for (let i = startIdx; i <= endIdx; i++) if (Math.abs(values[i]!) > widest) widest = Math.abs(values[i]!);
  return widest;
}

const brakingStart = (apexIdx: number, brakeBeforeApexM: number | null, stepMeters: number) => (brakeBeforeApexM == null ? null : apexIdx * stepMeters - brakeBeforeApexM);

/** Metres later (+) or earlier (-) that lap A starts braking; null when the laps do not brake for the corner in the same place. */
function brakesLaterBy({ apexIdx, refApexIdx, lap, ref }: CornerLoss, stepMeters: number): number | null {
  const a = brakingStart(apexIdx, lap.brakeBeforeApexM, stepMeters), b = brakingStart(refApexIdx, ref.brakeBeforeApexM, stepMeters);
  return a == null || b == null || Math.abs(a - b) > BRAKE_MATCH_M ? null : a - b;
}

const banded = (band: number, above: string, below: string) => (value: number) => (value > band ? above : value < -band ? below : LEVEL);

function lineColor(metres: number): string {
  if (Math.abs(metres) > LINE_FAR_M) return WORSE;
  return Math.abs(metres) >= LINE_NEAR_M ? FAIR : LEVEL;
}

const fuelBand = (unit: MapUnits["fuel"]) => (unit === "fraction" ? FUEL_BAND_L / NOMINAL_TANK_L : FUEL_BAND_L);

function difference(values: Float32Array, color: (value: number) => string, corner: (corner: CornerLoss) => number): Difference {
  return {
    colors: Array.from(values, color),
    corner: (at) => {
      const value = corner(at);
      return { value, color: color(value) };
    },
  };
}

const DIFFERENCES: Record<DifferenceMode, (pair: MapLapPair, units: MapUnits) => Difference> = {
  speed: ({ a, b }) => difference(subtract(a.speedMps, b.speedMps), banded(SPEED_BAND_MPS, BETTER, WORSE), ({ lap, ref }) => lap.minSpeedMps - ref.minSpeedMps),
  line: ({ loss }) => difference(loss.offsetM, lineColor, (corner) => widestWithin(loss.offsetM, corner)),
  brake: ({ a, b, stepMeters }) => {
    const values = averagedOver(subtract(a.brake, b.brake), Math.round(PEDAL_WINDOW_M / 2 / stepMeters));
    return {
      colors: Array.from(values, banded(PEDAL_BAND, WORSE, BETTER)),
      corner: (corner) => {
        const value = brakesLaterBy(corner, stepMeters);
        return value == null ? null : { value, color: value > 0 ? BETTER : WORSE };
      },
    };
  },
  throttle: ({ a, b, stepMeters }) => {
    const raw = subtract(a.throttle, b.throttle);
    return difference(averagedOver(raw, Math.round(PEDAL_WINDOW_M / 2 / stepMeters)), banded(PEDAL_BAND, BETTER, WORSE), (corner) => meanWithin(raw, corner));
  },
  grip: ({ a, b }) => {
    const values = subtract(gripShare(a), gripShare(b));
    return difference(values, banded(GRIP_BAND, BETTER, WORSE), (corner) => meanWithin(values, corner));
  },
  balance: ({ a, b }) => {
    const values = subtract(a.balanceDeg!, b.balanceDeg!);
    return difference(values, banded(BALANCE_BAND_DEG, UNDERSTEER, OVERSTEER), (corner) => meanWithin(values, corner));
  },
  fuel: ({ a, b, stepMeters }, units) => {
    const reach = Math.round(FUEL_WINDOW_M / 2 / stepMeters);
    const left = subtract(a.fuel, b.fuel);
    return difference(usedAround(left, reach), banded(fuelBand(units.fuel), WORSE, BETTER), ({ startIdx, endIdx }) => left[startIdx]! - left[endIdx]!);
  },
  wear: ({ a, b }) => {
    const values = subtract(wearAdded(a.tireWear!), wearAdded(b.tireWear!));
    return difference(values, banded(WEAR_BAND, WORSE, BETTER), ({ startIdx, endIdx }) => values[endIdx]! - values[startIdx]!);
  },
};

/** Empty when the value rounds to nothing. */
function signedText(value: number, digits: number, unit = ""): string {
  const magnitude = Math.abs(value).toFixed(digits);
  return Number(magnitude) === 0 ? "" : `${value > 0 ? "+" : "−"}${magnitude}${unit}`;
}

const LABEL_TEXT: Record<DifferenceMode, (value: number, units: MapUnits) => string> = {
  speed: (value, units) => signedText(units.speed(value), 0),
  line: (value) => signedText(value, 1, " m").slice(1),
  brake: (value) => signedText(value, 0, " m"),
  throttle: (value) => signedText(value * 100, 0, "%"),
  grip: (value) => signedText(value * 100, 0),
  balance: (value) => signedText(value, 1, "°"),
  fuel: (value, units) => (units.fuel === "fraction" ? signedText(value * 100, 3) : signedText(value * 1000, 0)),
  wear: (value) => signedText(value * 100, 2),
};

function largestCorners(mode: DifferenceMode, corners: readonly CornerLoss[], valueAt: Difference["corner"], units: MapUnits): LossMapOverlay["labels"] {
  const labels = corners.flatMap((corner) => {
    const found = valueAt(corner);
    if (!found || !Number.isFinite(found.value)) return [];
    const text = LABEL_TEXT[mode](found.value, units);
    return text ? [{ index: corner.index, text, ...found }] : [];
  });
  labels.sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  return new Map(labels.slice(0, LABELLED_CORNERS).map(({ index, text, color }) => [index, { text, color }]));
}

const legendOf = (better: string, level: string, worse: string): MapView["legend"] => [{ text: better, color: BETTER }, { text: level, color: LEVEL }, { text: worse, color: WORSE }];
const within = (amount: number, unit: string) => m.compare_map_within({ amount: `${Number(amount.toFixed(1))}${unit}` });

/** How the legends name the difference. */
export type MapWords = Record<"faster" | "slightlySlower" | "slower" | "brakesLess" | "brakesMore" | "throttleMore" | "throttleLess" | "gripMore" | "gripLess" | "understeersMore" | "oversteersMore" | "usedLess" | "usedMore" | "woreLess" | "woreMore" | "noteBrake", () => string>;

/** Names the first of two compared laps. */
export const LAP_A_WORDS: MapWords = {
  faster: () => m.compare_map_a_faster(),
  slightlySlower: () => m.compare_map_a_slightly_slower(),
  slower: () => m.compare_map_a_slower(),
  brakesLess: () => m.compare_map_brakes_less(),
  brakesMore: () => m.compare_map_brakes_more(),
  throttleMore: () => m.compare_map_throttle_more(),
  throttleLess: () => m.compare_map_throttle_less(),
  gripMore: () => m.compare_map_grip_more(),
  gripLess: () => m.compare_map_grip_less(),
  understeersMore: () => m.compare_map_understeers_more(),
  oversteersMore: () => m.compare_map_oversteers_more(),
  usedLess: () => m.compare_map_used_less(),
  usedMore: () => m.compare_map_used_more(),
  woreLess: () => m.compare_map_wore_less(),
  woreMore: () => m.compare_map_wore_more(),
  noteBrake: () => m.compare_map_note_brake(),
};

const LEGENDS: Record<MapMode, (words: MapWords, units: MapUnits) => Omit<MapView, "overlay">> = {
  time: (words) => ({
    legend: [{ text: words.faster(), color: BETTER }, { text: m.compare_map_level(), color: LEVEL }, { text: words.slightlySlower(), color: FAIR }, { text: words.slower(), color: WORSE }],
    note: null,
  }),
  speed: (words, units) => ({ legend: legendOf(words.faster(), within(units.speed(SPEED_BAND_MPS), ` ${units.speedLabel}`), words.slower()), note: m.compare_map_note_speed({ unit: units.speedLabel }) }),
  line: () => ({ legend: [{ text: m.compare_map_line_near(), color: LEVEL }, { text: m.compare_map_line_apart(), color: FAIR }, { text: m.compare_map_line_far(), color: WORSE }], note: m.compare_map_note_line() }),
  brake: (words) => ({ legend: legendOf(words.brakesLess(), within(PEDAL_BAND * 100, "%"), words.brakesMore()), note: words.noteBrake() }),
  throttle: (words) => ({ legend: legendOf(words.throttleMore(), within(PEDAL_BAND * 100, "%"), words.throttleLess()), note: m.compare_map_note_throttle() }),
  grip: (words) => ({ legend: legendOf(words.gripMore(), within(GRIP_BAND * 100, "%"), words.gripLess()), note: m.compare_map_note_grip() }),
  balance: (words) => ({
    legend: [{ text: words.understeersMore(), color: UNDERSTEER }, { text: within(BALANCE_BAND_DEG, "°"), color: LEVEL }, { text: words.oversteersMore(), color: OVERSTEER }],
    note: m.compare_map_note_average(),
  }),
  fuel: (words, units) => ({ legend: legendOf(words.usedLess(), m.compare_map_level(), words.usedMore()), note: m.compare_map_note_fuel({ unit: units.fuel === "fraction" ? "%" : "ml" }) }),
  wear: (words) => ({ legend: legendOf(words.woreLess(), m.compare_map_level(), words.woreMore()), note: m.compare_map_note_wear() }),
};

/** Colors, corner labels and legend of the map in one mode; null when either lap lacks the channel. */
export function buildMapView(mode: MapMode, pair: MapLapPair, units: MapUnits, words: MapWords): MapView | null {
  if (!isMapModeRecorded(mode, pair.a, pair.b)) return null;
  const legend = LEGENDS[mode](words, units);
  if (mode === "time") return legend;
  const { colors, corner } = DIFFERENCES[mode](pair, units);
  return { ...legend, overlay: { colors, labels: largestCorners(mode, pair.loss.corners, corner, units) } };
}
