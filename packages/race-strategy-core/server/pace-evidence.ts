import type { FourWheels } from "@raceiq/shared/racing/live/strategy";
import { isPaceLap, type LapClassification } from "@raceiq/shared/racing/lap-classification";
import type { GameId } from "@raceiq/shared/games/ids";
import { readClient } from "@raceiq/db";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { WetnessBucketSchema, type PaceCell, type PaceEvidence, type PitTimeModel, type WetnessBucket } from "@raceiq/shared/racing/strategy/race-time-strategy";
import { supportsRaceRefueling, wetnessRank } from "../contracts/race-rules";
import { getLapConditionsBackfillProgress } from "./lap-conditions-queries";

const HALF_LIFE_MS = 30 * 24 * 60 * 60 * 1000;
const MIN_COUNTED_LAPS_FOR_SLOPES = 8;
const MIN_WEAR_RANGE = 0.05;
const MIN_VALID_LAPS_FOR_CONFIDENCE = 5;
const INVALID_WEIGHT = 0.3;
const LIVE_SESSION_CLEAN_LAPS_FOR_FULL_WEIGHT = 5;

export interface PaceEvidenceKey {
  gameId: GameId;
  carId: string;
  trackId: string;
  pi: number | null;
}

export interface PaceFitLap {
  sessionId: number;
  lapSeconds: number;
  valid: boolean;
  classification: LapClassification | null;
  compounds: FourWheels<string | null> | null;
  wetness: WetnessBucket | null;
  fuelStart: number | null;
  wearStart: FourWheels<number | null> | null;
  recordedAt: string;
  damaged: boolean;
  status?: "ok" | "unavailable";
}

export interface PitTimeSettings {
  pitLaneLossSeconds: number;
  pitServiceBaseSeconds: number;
  pitFuelSecondsPerUnit: number;
  pitTyreChangeSeconds: number;
  pitEnergySecondsPerFraction: number;
}

export interface PitFitStop {
  inLapLossSeconds: number;
  outLapLossSeconds: number;
  stationarySeconds: number;
  stationaryIn: "in-lap" | "out-lap";
  fuelAdded: number | null;
  tyresChanged: FourWheels<boolean | null> | null;
  energyAdded: number | null;
}

export interface PaceLapQuery {
  compound: string | null;
  wetness: WetnessBucket;
  wear?: number | null;
  fuel?: number | null;
}

interface RegressionModel {
  base: number;
  wearSlope: number | null;
  fuelSlope: number | null;
  standardError: number;
}

interface FitPoint {
  y: number;
  wear: number | null;
  fuel: number | null;
  weight: number;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function clampNonNegative(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return value;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

function parseWheels<T>(raw: unknown): FourWheels<T | null> | null {
  if (raw == null) return null;
  try {
    const parsed: unknown = JSON.parse(String(raw));
    if (!Array.isArray(parsed) || parsed.length !== 4) return null;
    return parsed as FourWheels<T | null>;
  } catch {
    return null;
  }
}

function uniformCompound(compounds: FourWheels<string | null> | null): { compound: string | null } | null {
  if (compounds == null) return { compound: null };
  if (!Array.isArray(compounds) || compounds.length !== 4) return null;
  const normalized = compounds.map((value) => {
    if (value == null) return null;
    const trimmed = String(value).trim();
    return trimmed.length === 0 ? null : trimmed;
  });
  const first = normalized[0]!;
  if (!normalized.every((value) => value === first)) return null;
  return { compound: first };
}

function meanWear(wear: FourWheels<number | null> | null): number | null {
  if (wear == null || !Array.isArray(wear)) return null;
  const values = wear.map(finite).filter((value): value is number => value !== null);
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function recencyFactor(recordedAt: string, nowMs: number): number {
  const recordedMs = Date.parse(recordedAt);
  if (!Number.isFinite(recordedMs)) return 1;
  const ageMs = Math.max(0, nowMs - recordedMs);
  return 0.5 ** (ageMs / HALF_LIFE_MS);
}

function solveSystem(matrix: number[][], vector: number[]): number[] | null {
  const size = matrix.length;
  const augmented = matrix.map((row, index) => [...row, vector[index]!]);
  for (let column = 0; column < size; column++) {
    let pivot = column;
    for (let row = column + 1; row < size; row++) {
      if (Math.abs(augmented[row]![column]!) > Math.abs(augmented[pivot]![column]!)) pivot = row;
    }
    if (!Number.isFinite(augmented[pivot]![column]!) || Math.abs(augmented[pivot]![column]!) < 1e-12) return null;
    [augmented[column], augmented[pivot]] = [augmented[pivot]!, augmented[column]!];
    const divisor = augmented[column]![column]!;
    for (let index = column; index <= size; index++) augmented[column]![index] = augmented[column]![index]! / divisor;
    for (let row = 0; row < size; row++) {
      if (row === column) continue;
      const factor = augmented[row]![column]!;
      if (factor === 0) continue;
      for (let index = column; index <= size; index++) {
        augmented[row]![index] = augmented[row]![index]! - factor * augmented[column]![index]!;
      }
    }
  }
  return augmented.map((row) => row[size]!);
}

function invertMatrix(matrix: number[][]): number[][] | null {
  const size = matrix.length;
  const augmented = matrix.map((row, index) => [
    ...row,
    ...Array.from({ length: size }, (_, column) => (index === column ? 1 : 0)),
  ]);
  for (let column = 0; column < size; column++) {
    let pivot = column;
    for (let row = column + 1; row < size; row++) {
      if (Math.abs(augmented[row]![column]!) > Math.abs(augmented[pivot]![column]!)) pivot = row;
    }
    if (!Number.isFinite(augmented[pivot]![column]!) || Math.abs(augmented[pivot]![column]!) < 1e-12) return null;
    [augmented[column], augmented[pivot]] = [augmented[pivot]!, augmented[column]!];
    const divisor = augmented[column]![column]!;
    for (let index = column; index < size * 2; index++) augmented[column]![index] = augmented[column]![index]! / divisor;
    for (let row = 0; row < size; row++) {
      if (row === column) continue;
      const factor = augmented[row]![column]!;
      if (factor === 0) continue;
      for (let index = column; index < size * 2; index++) {
        augmented[row]![index] = augmented[row]![index]! - factor * augmented[column]![index]!;
      }
    }
  }
  return augmented.map((row) => row.slice(size));
}

function fitLinear(points: readonly FitPoint[], features: (point: FitPoint) => number[] | null): {
  coefficients: number[];
  inverse: number[][];
  rss: number;
} | null {
  const rows: { x: number[]; y: number; weight: number }[] = [];
  for (const point of points) {
    const x = features(point);
    if (!x) continue;
    rows.push({ x, y: point.y, weight: point.weight });
  }
  if (rows.length === 0) return null;
  const size = rows[0]!.x.length;
  if (rows.length < size) return null;
  const matrix = Array.from({ length: size }, () => Array.from({ length: size }, () => 0));
  const vector = Array.from({ length: size }, () => 0);
  for (const row of rows) {
    for (let i = 0; i < size; i++) {
      vector[i] += row.weight * row.x[i]! * row.y;
      for (let j = 0; j < size; j++) matrix[i]![j] += row.weight * row.x[i]! * row.x[j]!;
    }
  }
  const coefficients = solveSystem(matrix, vector);
  if (!coefficients || coefficients.some((value) => !Number.isFinite(value))) return null;
  const inverse = invertMatrix(matrix);
  if (!inverse) return null;
  let rss = 0;
  for (const row of rows) {
    const predicted = coefficients.reduce((sum, coefficient, index) => sum + coefficient * row.x[index]!, 0);
    rss += row.weight * (row.y - predicted) ** 2;
  }
  return { coefficients, inverse, rss };
}

function standardErrorOfPrediction(
  rows: readonly { x: number[]; y: number; weight: number }[],
  coefficients: readonly number[],
  inverse: readonly number[][],
  rss: number,
): number {
  const size = coefficients.length;
  const count = rows.length;
  if (count === 0 || size === 0) return 0;
  const degreesOfFreedom = Math.max(1, count - size);
  const mse = rss / degreesOfFreedom;
  const means = Array.from({ length: size }, (_, column) => {
    if (column === 0) return 1;
    let weight = 0;
    let total = 0;
    for (const row of rows) {
      weight += row.weight;
      total += row.weight * row.x[column]!;
    }
    return weight > 0 ? total / weight : 0;
  });
  let variance = 0;
  for (let i = 0; i < size; i++) {
    for (let j = 0; j < size; j++) variance += means[i]! * inverse[i]![j]! * means[j]!;
  }
  const value = Math.sqrt(Math.max(0, mse * variance));
  return Number.isFinite(value) ? value : 0;
}

function regressionSummary(points: readonly FitPoint[], model: { coefficients: number[]; inverse: number[][]; rss: number }): RegressionModel {
  const features = (point: FitPoint) => model.coefficients.map((_, index) => {
    if (index === 0) return 1;
    if (index === 1 && model.coefficients.length >= 2) return point.wear;
    return point.fuel;
  });
  const rows: { x: number[]; y: number; weight: number }[] = [];
  for (const point of points) {
    const x = features(point);
    if (x.some((value) => value == null)) continue;
    rows.push({ x: x as number[], y: point.y, weight: point.weight });
  }
  const standardError = standardErrorOfPrediction(rows, model.coefficients, model.inverse, model.rss);
  return {
    base: model.coefficients[0]!,
    wearSlope: model.coefficients.length >= 2 ? model.coefficients[1]! : null,
    fuelSlope: model.coefficients.length >= 3 ? model.coefficients[2]! : null,
    standardError,
  };
}

function weightedCorrelation(rows: readonly { wear: number; fuel: number; weight: number }[]): number {
  if (rows.length < 2) return 0;
  let totalWeight = 0;
  let meanWear = 0;
  let meanFuel = 0;
  for (const row of rows) {
    totalWeight += row.weight;
    meanWear += row.weight * row.wear;
    meanFuel += row.weight * row.fuel;
  }
  if (totalWeight <= 0) return 0;
  meanWear /= totalWeight;
  meanFuel /= totalWeight;
  let covariance = 0;
  let wearVariance = 0;
  let fuelVariance = 0;
  for (const row of rows) {
    const dw = row.wear - meanWear;
    const df = row.fuel - meanFuel;
    covariance += row.weight * dw * df;
    wearVariance += row.weight * dw * dw;
    fuelVariance += row.weight * df * df;
  }
  const denominator = Math.sqrt(wearVariance * fuelVariance);
  if (!(denominator > 1e-12)) return 0;
  const correlation = covariance / denominator;
  return Number.isFinite(correlation) ? correlation : 0;
}

function fitCellRegression(points: readonly FitPoint[], countedLaps: number): RegressionModel {
  const weightedMean = (() => {
    let weight = 0;
    let total = 0;
    for (const point of points) {
      weight += point.weight;
      total += point.weight * point.y;
    }
    return weight > 0 ? total / weight : 0;
  })();
  const baseModel = fitLinear(points, () => [1]);
  if (baseModel === null) {
    return { base: weightedMean, wearSlope: null, fuelSlope: null, standardError: 0 };
  }
  const baseSummary = regressionSummary(points, baseModel);
  const wearValues = points.map((point) => point.wear).filter((value): value is number => value !== null && Number.isFinite(value));
  const wearRange = wearValues.length > 0 ? Math.max(...wearValues) - Math.min(...wearValues) : 0;
  if (countedLaps < MIN_COUNTED_LAPS_FOR_SLOPES || wearRange < MIN_WEAR_RANGE) return baseSummary;

  const wearPoints = points.filter((point) => point.wear !== null && Number.isFinite(point.wear));
  const wearModel = fitLinear(wearPoints, (point) => [1, point.wear!]);
  if (wearModel === null) return baseSummary;
  const wearSummary = regressionSummary(wearPoints, wearModel);

  const fuelPoints = wearPoints.filter((point) => point.fuel !== null && Number.isFinite(point.fuel));
  const fuelValues = fuelPoints.map((point) => point.fuel!);
  if (fuelValues.length < 3) return wearSummary;
  const largestFuel = Math.max(...fuelValues);
  const fuelRange = largestFuel - Math.min(...fuelValues);
  if (!(largestFuel > 0) || fuelRange < 0.1 * largestFuel) return wearSummary;
  const correlation = weightedCorrelation(fuelPoints.map((point) => ({ wear: point.wear!, fuel: point.fuel!, weight: point.weight })));
  if (!(Math.abs(correlation) < 0.9)) return wearSummary;

  const fuelModel = fitLinear(fuelPoints, (point) => [1, point.wear!, point.fuel!]);
  if (fuelModel === null) return wearSummary;
  const fuelSummary = regressionSummary(fuelPoints, fuelModel);
  if (!Number.isFinite(fuelSummary.base) || !Number.isFinite(fuelSummary.wearSlope!) || !Number.isFinite(fuelSummary.fuelSlope!)) {
    return wearSummary;
  }
  return fuelSummary;
}

export function fitPaceCells(laps: readonly PaceFitLap[], options: { sessionId?: number | null; now?: Date } = {}): PaceCell[] {
  const nowMs = (options.now ?? new Date()).getTime();
  const selectedSession = options.sessionId ?? null;
  const groups = new Map<string, { compound: string | null; wetness: WetnessBucket; rows: (PaceFitLap & { compound: string | null; wear: number | null; wetness: WetnessBucket })[] }>();

  for (const lap of laps) {
    if (lap.damaged || lap.status === "unavailable") continue;
    if (!Number.isFinite(lap.lapSeconds) || lap.lapSeconds <= 0) continue;
    if (!isPaceLap(lap.classification)) continue;
    const compound = uniformCompound(lap.compounds);
    if (!compound) continue;
    const wetness: WetnessBucket = WetnessBucketSchema.safeParse(lap.wetness).success ? lap.wetness! : "unknown";
    const key = `${wetness}\u0000${compound.compound ?? "\u0000"}`;
    let group = groups.get(key);
    if (!group) {
      group = { compound: compound.compound, wetness, rows: [] };
      groups.set(key, group);
    }
    group.rows.push({ ...lap, compound: compound.compound, wear: meanWear(lap.wearStart), wetness });
  }

  const cells: PaceCell[] = [];
  for (const group of groups.values()) {
    const sessionRows = selectedSession === null ? [] : group.rows.filter((row) => row.sessionId === selectedSession);
    const historyRows = selectedSession === null ? group.rows : group.rows.filter((row) => row.sessionId !== selectedSession);
    const sessionValid = sessionRows.filter((row) => row.valid).length;
    const sessionShare = selectedSession === null ? 0 : Math.min(1, sessionValid / LIVE_SESSION_CLEAN_LAPS_FOR_FULL_WEIGHT);
    const historyShare = selectedSession === null ? 1 : 1 - sessionShare;

    const activeEntries: { row: (typeof group.rows)[number]; group: "session" | "history"; target: number }[] = [];
    if (sessionShare > 0) for (const row of sessionRows) activeEntries.push({ row, group: "session", target: sessionShare });
    if (historyShare > 0) for (const row of historyRows) activeEntries.push({ row, group: "history", target: historyShare });
    if (activeEntries.length === 0) continue;

    const validLaps = activeEntries.filter((entry) => entry.row.valid).length;
    const included = activeEntries.filter((entry) => entry.row.valid || validLaps < MIN_VALID_LAPS_FOR_CONFIDENCE);
    if (included.length === 0) continue;

    const rawTotals = new Map<string, number>();
    const rawWeights = included.map((entry) => {
      const baseWeight = entry.row.valid ? 1 : INVALID_WEIGHT;
      const rawWeight = baseWeight * recencyFactor(entry.row.recordedAt, nowMs);
      rawTotals.set(entry.group, (rawTotals.get(entry.group) ?? 0) + rawWeight);
      return { entry, rawWeight };
    });
    const points: FitPoint[] = [];
    for (const { entry, rawWeight } of rawWeights) {
      const rawTotal = rawTotals.get(entry.group) ?? 0;
      if (!(rawTotal > 0) || !(entry.target > 0)) continue;
      const weight = rawWeight * (entry.target / rawTotal);
      if (!(weight > 0)) continue;
      points.push({
        y: entry.row.lapSeconds,
        wear: entry.row.wear,
        fuel: finite(entry.row.fuelStart),
        weight,
      });
    }
    if (points.length === 0) continue;
    const regression = fitCellRegression(points, points.length);
    cells.push({
      compound: group.compound,
      wetness: group.wetness,
      baseLapSeconds: regression.base,
      wearSlope: regression.wearSlope,
      fuelSlope: regression.fuelSlope,
      laps: points.length,
      validLaps,
      standardError: regression.standardError,
      confidence: validLaps < MIN_VALID_LAPS_FOR_CONFIDENCE ? "low" : "measured",
    });
  }
  cells.sort((a, b) => wetnessRank(a.wetness) - wetnessRank(b.wetness)
    || (a.compound ?? "").localeCompare(b.compound ?? ""));
  return cells;
}

function hasTyreChange(stop: Pick<PitFitStop, "tyresChanged">): boolean {
  return stop.tyresChanged?.some((value) => value === true) ?? false;
}

function knownTyreChange(stop: Pick<PitFitStop, "tyresChanged">): boolean | null {
  if (stop.tyresChanged == null) return null;
  return hasTyreChange(stop);
}

function variedAtLeastThree(features: readonly number[]): boolean {
  if (features.length < 3) return false;
  const distinct = new Set(features.map((value) => Math.round(value * 1e6) / 1e6));
  return distinct.size >= 2;
}

function settingsModel(stops: number, gameId: GameId, settings: PitTimeSettings): PitTimeModel {
  const laneLoss = clampNonNegative(settings.pitLaneLossSeconds);
  const serviceBase = clampNonNegative(settings.pitServiceBaseSeconds);
  const inLapLoss = laneLoss / 2;
  return {
    inLapLossSeconds: inLapLoss,
    outLapLossSeconds: laneLoss - inLapLoss,
    laneLossSeconds: laneLoss,
    serviceBaseSeconds: serviceBase,
    fuelSecondsPerUnit: supportsRaceRefueling(gameId) ? clampNonNegative(settings.pitFuelSecondsPerUnit) : 0,
    tyreChangeSeconds: clampNonNegative(settings.pitTyreChangeSeconds),
    energySecondsPerFraction: clampNonNegative(settings.pitEnergySecondsPerFraction),
    serviceComposition: "sum",
    standardError: 0.25 * (laneLoss + serviceBase),
    stops,
    source: "settings",
  };
}

function optimizeMaxCoefficient(
  targets: readonly number[],
  constants: readonly number[],
  features: readonly number[],
  otherTerms: readonly number[],
  lowerBound: number,
  upperBound: number,
): number {
  const evaluate = (value: number): number => {
    let sse = 0;
    for (let index = 0; index < targets.length; index++) {
      const term = Math.max(value * features[index]!, otherTerms[index]!);
      const residual = targets[index]! - constants[index]! - term;
      sse += residual * residual;
    }
    return sse;
  };
  const maxTarget = Math.max(0, ...targets);
  let maxFeature = 0;
  for (const feature of features) if (feature > maxFeature) maxFeature = feature;
  const high = Math.max(upperBound, maxFeature > 0 ? (maxTarget / maxFeature) * 2 : 100, 1);
  const low = Math.max(0, lowerBound);
  const candidates = [low, high];
  for (let index = 0; index < targets.length; index++) {
    const feature = features[index]!;
    if (feature > 1e-12) {
      const breakpoint = otherTerms[index]! / feature;
      if (breakpoint >= low && breakpoint <= high) candidates.push(breakpoint);
    }
  }
  const breakpoints = candidates.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  const unique = breakpoints.filter((value, index) => index === 0 || Math.abs(value - breakpoints[index - 1]!) > 1e-9);
  for (let index = 0; index < unique.length - 1; index++) {
    const segmentLow = unique[index]!;
    const segmentHigh = unique[index + 1]!;
    const midpoint = (segmentLow + segmentHigh) / 2;
    let numerator = 0;
    let denominator = 0;
    for (let row = 0; row < targets.length; row++) {
      const feature = features[row]!;
      if (midpoint * feature > otherTerms[row]!) {
        numerator += feature * (targets[row]! - constants[row]!);
        denominator += feature * feature;
      }
    }
    if (denominator > 1e-12) {
      const candidate = Math.min(segmentHigh, Math.max(segmentLow, numerator / denominator));
      if (Number.isFinite(candidate)) candidates.push(candidate);
    }
  }
  let best = low;
  let bestSse = evaluate(low);
  for (const candidate of candidates) {
    if (!Number.isFinite(candidate) || candidate < 0) continue;
    const sse = evaluate(candidate);
    if (sse < bestSse) {
      best = candidate;
      bestSse = sse;
    }
  }
  return best;
}

interface ServiceSolveResult {
  base: number;
  fuel: number;
  tyre: number;
  energy: number;
  sse: number;
}

function solveService(
  composition: "sum" | "max",
  targets: readonly number[],
  fuelFeatures: readonly number[],
  tyreFeatures: readonly number[],
  energyFeatures: readonly number[],
  free: { fuel: boolean; tyre: boolean; energy: boolean },
  fixed: { fuel: number; tyre: number; energy: number },
): ServiceSolveResult {
  let base = targets.length > 0 ? targets.reduce((sum, value) => sum + value, 0) / targets.length : 0;
  let fuel = fixed.fuel;
  let tyre = fixed.tyre;
  let energy = fixed.energy;
  const count = targets.length;
  const predictService = (index: number, b: number, f: number, t: number, e: number): number => {
    const fuelTerm = f * fuelFeatures[index]!;
    const tyreTerm = t * tyreFeatures[index]!;
    return b + (composition === "max" ? Math.max(fuelTerm, tyreTerm) : fuelTerm + tyreTerm) + e * energyFeatures[index]!;
  };
  const sseOf = (b: number, f: number, t: number, e: number): number => {
    let sse = 0;
    for (let index = 0; index < count; index++) {
      const residual = targets[index]! - predictService(index, b, f, t, e);
      sse += residual * residual;
    }
    return sse;
  };
  let previousSse = sseOf(base, fuel, tyre, energy);
  for (let iteration = 0; iteration < 512; iteration++) {
    let bestBaseNumerator = 0;
    for (let index = 0; index < count; index++) {
      bestBaseNumerator += targets[index]! - (predictService(index, 0, fuel, tyre, energy));
    }
    base = clampNonNegative(count > 0 ? bestBaseNumerator / count : 0);

    if (free.fuel) {
      if (composition === "sum") {
        let numerator = 0;
        let denominator = 0;
        for (let index = 0; index < count; index++) {
          const fixedPrediction = base + tyre * tyreFeatures[index]! + energy * energyFeatures[index]!;
          const feature = fuelFeatures[index]!;
          numerator += feature * (targets[index]! - fixedPrediction);
          denominator += feature * feature;
        }
        if (denominator > 1e-12) fuel = clampNonNegative(numerator / denominator);
      } else {
        const constants = targets.map((_, index) => base + energy * energyFeatures[index]!);
        const otherTerms = tyreFeatures.map((feature) => tyre * feature);
        fuel = optimizeMaxCoefficient(targets, constants, fuelFeatures, otherTerms, 0, 100);
      }
    }
    if (free.tyre) {
      if (composition === "sum") {
        let numerator = 0;
        let denominator = 0;
        for (let index = 0; index < count; index++) {
          const fixedPrediction = base + fuel * fuelFeatures[index]! + energy * energyFeatures[index]!;
          const feature = tyreFeatures[index]!;
          numerator += feature * (targets[index]! - fixedPrediction);
          denominator += feature * feature;
        }
        if (denominator > 1e-12) tyre = clampNonNegative(numerator / denominator);
      } else {
        const constants = targets.map((_, index) => base + energy * energyFeatures[index]!);
        const otherTerms = fuelFeatures.map((feature) => fuel * feature);
        tyre = optimizeMaxCoefficient(targets, constants, tyreFeatures, otherTerms, 0, 100);
      }
    }
    if (free.energy) {
      let numerator = 0;
      let denominator = 0;
      for (let index = 0; index < count; index++) {
        const fuelTerm = fuel * fuelFeatures[index]!;
        const tyreTerm = tyre * tyreFeatures[index]!;
        const fixedPrediction = base + (composition === "max" ? Math.max(fuelTerm, tyreTerm) : fuelTerm + tyreTerm);
        const feature = energyFeatures[index]!;
        numerator += feature * (targets[index]! - fixedPrediction);
        denominator += feature * feature;
      }
      if (denominator > 1e-12) energy = clampNonNegative(numerator / denominator);
    }
    const sse = sseOf(base, fuel, tyre, energy);
    if (Math.abs(previousSse - sse) < 1e-12) {
      previousSse = sse;
      break;
    }
    previousSse = sse;
  }
  return { base, fuel, tyre, energy, sse: previousSse };
}

export function fitPitTimeModel(stops: readonly PitFitStop[], gameId: GameId, settings: PitTimeSettings): PitTimeModel {
  const validStops = stops.filter((stop) =>
    Number.isFinite(stop.inLapLossSeconds) && Number.isFinite(stop.outLapLossSeconds)
    && Number.isFinite(stop.stationarySeconds) && stop.stationaryIn != null);
  if (validStops.length < 2) return settingsModel(validStops.length, gameId, settings);

  const inDriving = validStops.map((stop) => clampNonNegative(
    stop.inLapLossSeconds - (stop.stationaryIn === "in-lap" ? clampNonNegative(stop.stationarySeconds) : 0),
  ));
  const outDriving = validStops.map((stop) => clampNonNegative(
    stop.outLapLossSeconds - (stop.stationaryIn === "out-lap" ? clampNonNegative(stop.stationarySeconds) : 0),
  ));
  const inLapLoss = median(inDriving);
  const outLapLoss = median(outDriving);
  const laneLoss = inLapLoss + outLapLoss;

  const refueling = supportsRaceRefueling(gameId);
  const fuelFeatures = validStops.map((stop) => refueling ? clampNonNegative(stop.fuelAdded ?? 0) : 0);
  const tyreFeatures = validStops.map((stop) => hasTyreChange(stop) ? 1 : 0);
  const energyFeatures = validStops.map((stop) => clampNonNegative(stop.energyAdded ?? 0));
  const tyreKnown = validStops.map((stop) => knownTyreChange(stop));
  const tyreTrueCount = tyreKnown.filter((value) => value === true).length;
  const tyreFalseCount = tyreKnown.filter((value) => value === false).length;
  const free = {
    fuel: refueling && variedAtLeastThree(fuelFeatures),
    tyre: tyreTrueCount > 0 && tyreFalseCount > 0,
    energy: variedAtLeastThree(energyFeatures),
  };
  const fixed = {
    fuel: refueling ? clampNonNegative(settings.pitFuelSecondsPerUnit) : 0,
    tyre: clampNonNegative(settings.pitTyreChangeSeconds),
    energy: clampNonNegative(settings.pitEnergySecondsPerFraction),
  };
  const targets = validStops.map((stop) => clampNonNegative(stop.stationarySeconds));
  const bothServiceStops = validStops.filter((_, index) => fuelFeatures[index]! > 0 && tyreFeatures[index] === 1).length;
  const oneServiceStops = validStops.filter((_, index) => (fuelFeatures[index]! > 0) !== (tyreFeatures[index] === 1)).length;
  const allowMax = bothServiceStops >= 2 && oneServiceStops >= 1;

  const sumResult = solveService("sum", targets, fuelFeatures, tyreFeatures, energyFeatures, free, fixed);
  let composition: "sum" | "max" = "sum";
  let result = sumResult;
  if (allowMax) {
    const maxResult = solveService("max", targets, fuelFeatures, tyreFeatures, energyFeatures, free, fixed);
    if (maxResult.sse < sumResult.sse - 1e-9) {
      composition = "max";
      result = maxResult;
    }
  }

  const serviceBaseSeconds = clampNonNegative(result.base);
  const fuelSecondsPerUnit = clampNonNegative(result.fuel);
  const tyreChangeSeconds = clampNonNegative(result.tyre);
  const energySecondsPerFraction = clampNonNegative(result.energy);

  const energyUsed = gameId === "lmu" || energyFeatures.some((value) => value > 0);
  const fuelUsed = refueling;
  const source: PitTimeModel["source"] = (!fuelUsed || free.fuel)
    && free.tyre
    && (!energyUsed || free.energy)
    ? "measured"
    : "settings";

  const residuals = validStops.map((stop, index) => {
    const fuelTerm = fuelSecondsPerUnit * fuelFeatures[index]!;
    const tyreTerm = tyreChangeSeconds * tyreFeatures[index]!;
    const service = serviceBaseSeconds + (composition === "max" ? Math.max(fuelTerm, tyreTerm) : fuelTerm + tyreTerm)
      + energySecondsPerFraction * energyFeatures[index]!;
    const predictedTotal = laneLoss + service;
    const actualTotal = inDriving[index]! + outDriving[index]! + clampNonNegative(stop.stationarySeconds);
    return actualTotal - predictedTotal;
  });
  const residualSse = residuals.reduce((sum, value) => sum + value * value, 0);
  const standardError = Math.sqrt(residualSse / Math.max(1, validStops.length - 1));

  return {
    inLapLossSeconds: inLapLoss,
    outLapLossSeconds: outLapLoss,
    laneLossSeconds: laneLoss,
    serviceBaseSeconds,
    fuelSecondsPerUnit,
    tyreChangeSeconds,
    energySecondsPerFraction,
    serviceComposition: composition,
    standardError: Number.isFinite(standardError) ? standardError : 0,
    stops: validStops.length,
    source,
  };
}

function baseCachePrefix(key: PaceEvidenceKey): string {
  return `${key.gameId}\u0000${key.carId}\u0000${key.trackId}\u0000${key.pi === null ? "null" : String(key.pi)}\u0000`;
}

function cacheKey(key: PaceEvidenceKey, sessionId: number | null): string {
  return `${baseCachePrefix(key)}session:${sessionId === null ? "none" : String(sessionId)}`;
}

const evidenceCache = new Map<string, { cells: PaceCell[]; pitTime: PitTimeModel; asOf: string; stamp: string }>();

async function evidenceStamp(key: PaceEvidenceKey): Promise<string> {
  const forzaPiClause = key.gameId === "fm-2023" ? " AND pi IS ?" : "";
  const args: (string | number | null)[] = [key.gameId, key.carId, key.trackId];
  if (key.gameId === "fm-2023") args.push(key.pi);
  const laps = await readClient.execute({
    sql: `SELECT COUNT(*) AS n, COALESCE(MAX(lap_id), 0) AS newest FROM lap_conditions WHERE status='ok' AND game_id=? AND car_id=? AND track_id=?${forzaPiClause}`,
    args,
  });
  const stops = await readClient.execute({
    sql: `SELECT COUNT(*) AS n, COALESCE(MAX(recorded_at), '') AS newest FROM pit_stop_measurements WHERE game_id=? AND car_id=? AND track_id=?${forzaPiClause}`,
    args,
  });
  return `${laps.rows[0]!.n}:${laps.rows[0]!.newest}:${stops.rows[0]!.n}:${stops.rows[0]!.newest}`;
}

export function invalidatePaceEvidence(key: PaceEvidenceKey): void {
  const prefix = baseCachePrefix(key);
  for (const cacheKeyValue of evidenceCache.keys()) {
    if (cacheKeyValue.startsWith(prefix)) evidenceCache.delete(cacheKeyValue);
  }
}

export function clearPaceEvidenceCache(): void {
  evidenceCache.clear();
}

async function loadFitLaps(key: PaceEvidenceKey): Promise<PaceFitLap[]> {
  const forzaPiClause = key.gameId === "fm-2023" ? " AND pi IS ?" : "";
  const args: (string | number | null)[] = [key.gameId, key.carId, key.trackId];
  if (key.gameId === "fm-2023") args.push(key.pi);
  const result = await readClient.execute({
    sql: `SELECT session_id, lap_seconds, valid, classification, compounds, wetness,
      fuel_start, wear_start, recorded_at, damaged, status
      FROM lap_conditions
      WHERE status='ok' AND game_id=? AND car_id=? AND track_id=?${forzaPiClause}`,
    args,
  });
  return result.rows.map((row) => ({
    sessionId: Number(row.session_id),
    lapSeconds: Number(row.lap_seconds),
    valid: Number(row.valid) === 1,
    classification: row.classification == null ? null : String(row.classification) as LapClassification,
    compounds: parseWheels<string>(row.compounds),
    wetness: row.wetness == null ? null : String(row.wetness) as WetnessBucket,
    fuelStart: finite(row.fuel_start === null || row.fuel_start === undefined ? null : Number(row.fuel_start)),
    wearStart: parseWheels<number>(row.wear_start),
    recordedAt: String(row.recorded_at),
    damaged: Number(row.damaged) === 1,
    status: String(row.status) === "unavailable" ? "unavailable" : "ok",
  }));
}

async function loadPitStops(key: PaceEvidenceKey): Promise<PitFitStop[]> {
  const forzaPiClause = key.gameId === "fm-2023" ? " AND pi IS ?" : "";
  const args: (string | number | null)[] = [key.gameId, key.carId, key.trackId];
  if (key.gameId === "fm-2023") args.push(key.pi);
  const result = await readClient.execute({
    sql: `SELECT in_lap_loss_seconds, out_lap_loss_seconds, stationary_seconds, stationary_in,
      fuel_added, tyres_changed, energy_added
      FROM pit_stop_measurements
      WHERE game_id=? AND car_id=? AND track_id=?${forzaPiClause}
      ORDER BY recorded_at ASC, session_id ASC, lap ASC`,
    args,
  });
  return result.rows.map((row) => ({
    inLapLossSeconds: Number(row.in_lap_loss_seconds),
    outLapLossSeconds: Number(row.out_lap_loss_seconds),
    stationarySeconds: Number(row.stationary_seconds),
    stationaryIn: String(row.stationary_in) === "in-lap" ? "in-lap" : "out-lap",
    fuelAdded: row.fuel_added == null ? null : finite(Number(row.fuel_added)),
    tyresChanged: parseWheels<boolean>(row.tyres_changed),
    energyAdded: row.energy_added == null ? null : finite(Number(row.energy_added)),
  }));
}

export async function getPaceEvidence(
  key: PaceEvidenceKey,
  options: { sessionId?: number | null; now?: Date } = {},
): Promise<PaceEvidence> {
  const now = options.now ?? new Date();
  const sessionId = options.sessionId ?? null;
  const cacheKeyValue = cacheKey(key, sessionId);
  const backfill = await getLapConditionsBackfillProgress();
  const stamp = await evidenceStamp(key);
  const cached = evidenceCache.get(cacheKeyValue);
  if (cached && cached.stamp === stamp) return { cells: cached.cells, pitTime: cached.pitTime, asOf: cached.asOf, backfill };
  const laps = await loadFitLaps(key);
  const cells = fitPaceCells(laps, { sessionId, now });
  const stops = await loadPitStops(key);
  const settings = loadSettings();
  const pitTime = fitPitTimeModel(stops, key.gameId, settings);
  const entry = { cells, pitTime, asOf: now.toISOString(), stamp };
  evidenceCache.set(cacheKeyValue, entry);
  if (evidenceCache.size > 256) {
    const oldest = evidenceCache.keys().next().value;
    if (oldest) evidenceCache.delete(oldest);
  }
  return { cells, pitTime, asOf: entry.asOf, backfill };
}

export function paceModelLapSeconds(evidence: Pick<PaceEvidence, "cells">, query: PaceLapQuery): number | null {
  const targetCompound = query.compound?.trim().toLowerCase() ?? null;
  const cell = evidence.cells.find((candidate) => {
    if (candidate.wetness !== query.wetness) return false;
    const candidateCompound = candidate.compound?.trim().toLowerCase() ?? null;
    return candidateCompound === targetCompound;
  });
  if (!cell) return null;
  const value = cell.baseLapSeconds
    + (cell.wearSlope ?? 0) * (finite(query.wear) ?? 0)
    + (cell.fuelSlope ?? 0) * (finite(query.fuel) ?? 0);
  return Number.isFinite(value) ? value : null;
}

type WetnessCategory = "dry" | "wet" | "unknown";

function wetnessCategory(wetness: WetnessBucket): WetnessCategory {
  if (wetness === "dry" || wetness === "damp") return "dry";
  if (wetness === "wet" || wetness === "very-wet") return "wet";
  return "unknown";
}

function normalizedCompound(compound: string | null): string | null {
  return compound?.trim().toLowerCase() ?? null;
}

export function fittedCompoundOf(compounds: FourWheels<string | null> | null): string | null {
  return uniformCompound(compounds)?.compound ?? null;
}

export function withFittedCompoundCell(
  evidence: PaceEvidence,
  liveLaps: readonly PaceFitLap[],
  fitted: string | null,
  wetness: WetnessBucket,
): PaceEvidence {
  if (!fitted) return evidence;
  const category = wetnessCategory(wetness);
  const target = normalizedCompound(fitted);
  const inCategory = evidence.cells.filter((cell) => wetnessCategory(cell.wetness) === category);
  if (inCategory.some((cell) => normalizedCompound(cell.compound) === target)) return evidence;
  const live = fitPaceCells(
    liveLaps.filter((lap) => lap.wetness != null && wetnessCategory(lap.wetness) === category && normalizedCompound(fittedCompoundOf(lap.compounds)) === target),
  ).filter((cell) => cell.validLaps >= 2).sort((a, b) => b.validLaps - a.validLaps)[0];
  if (live) return { ...evidence, cells: [...evidence.cells, { ...live, compound: fitted, wetness }] };
  const donor = [...inCategory].sort((a, b) => b.laps - a.laps)[0];
  if (!donor) return evidence;
  return { ...evidence, cells: [...evidence.cells, { ...donor, compound: fitted, wetness, confidence: "low" }] };
}

export async function getFittedCompoundEvidence(
  evidence: PaceEvidence,
  sessionId: number,
  compounds: FourWheels<string | null> | null,
  wetness: WetnessBucket,
): Promise<PaceEvidence> {
  const fitted = fittedCompoundOf(compounds);
  if (!fitted) return evidence;
  const result = await readClient.execute({
    sql: `SELECT session_id, lap_seconds, valid, classification, compounds, wetness,
      fuel_start, wear_start, recorded_at, damaged, status
      FROM lap_conditions WHERE status='ok' AND session_id=?`,
    args: [sessionId],
  });
  const laps: PaceFitLap[] = result.rows.map((row) => ({
    sessionId: Number(row.session_id),
    lapSeconds: Number(row.lap_seconds),
    valid: Number(row.valid) === 1,
    classification: row.classification == null ? null : String(row.classification) as LapClassification,
    compounds: parseWheels<string>(row.compounds),
    wetness: row.wetness == null ? null : String(row.wetness) as WetnessBucket,
    fuelStart: finite(row.fuel_start === null || row.fuel_start === undefined ? null : Number(row.fuel_start)),
    wearStart: parseWheels<number>(row.wear_start),
    recordedAt: String(row.recorded_at),
    damaged: Number(row.damaged) === 1,
    status: "ok",
  }));
  return withFittedCompoundCell(evidence, laps, fitted, wetness);
}
