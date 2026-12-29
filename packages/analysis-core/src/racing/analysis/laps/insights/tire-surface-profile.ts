import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LapInsight } from "./types";
import { celsius, temperatureScale, temperatureValue, WHEELS, type TireTemperaturePacketUnit, type Wheel } from "./tire-channels";

const SURFACE_PROFILE_FIELDS = {
  FL: ["TireSurfaceTempInnerFL", "TireSurfaceTempMiddleFL", "TireSurfaceTempOuterFL"],
  FR: ["TireSurfaceTempInnerFR", "TireSurfaceTempMiddleFR", "TireSurfaceTempOuterFR"],
  RL: ["TireSurfaceTempInnerRL", "TireSurfaceTempMiddleRL", "TireSurfaceTempOuterRL"],
  RR: ["TireSurfaceTempInnerRR", "TireSurfaceTempMiddleRR", "TireSurfaceTempOuterRR"],
} as const satisfies Record<Wheel, readonly [keyof TelemetryPacket, keyof TelemetryPacket, keyof TelemetryPacket]>;

interface SurfaceWindow {
  edge: number;
  shape: number;
  edgeSign: number;
  shapeSign: number;
  start: number;
  frame: number;
}

interface SurfacePattern {
  value: "edge" | "shape";
  sign: "edgeSign" | "shapeSign";
  id: string;
  label: string;
  hotterWhenPositive: string;
  hotterWhenNegative: string;
}

const SURFACE_PATTERNS: readonly SurfacePattern[] = [
  {
    value: "edge", sign: "edgeSign", id: "edge-imbalance", label: "Persistent Tire Edge Gradient",
    hotterWhenPositive: "inner edge", hotterWhenNegative: "outer edge",
  },
  {
    value: "shape", sign: "shapeSign", id: "pressure-shape", label: "Persistent Tire Tread Gradient",
    hotterWhenPositive: "center", hotterWhenNegative: "shoulders",
  },
];

/** Direction that held for at least 1.6 s of a two-second window, or 0. */
function windowSign(stable: boolean, positiveSeconds: number, negativeSeconds: number): number {
  if (!stable) return 0;
  if (positiveSeconds >= 1.6) return 1;
  return negativeSeconds >= 1.6 ? -1 : 0;
}

/** Collects separated two-second windows per wheel and reports temperature gradients that persist across them. */
export function createSurfaceProfileScan(telemetry: readonly TelemetryPacket[], packetUnit: TireTemperaturePacketUnit) {
  const { factor, unit } = temperatureScale(packetUnit);
  const windows: SurfaceWindow[][] = WHEELS.map(() => []);
  const waiting = [3, 3, 3, 3], windowSeconds = [0, 0, 0, 0];
  const edgeSums = [0, 0, 0, 0], shapeSums = [0, 0, 0, 0];
  const positiveEdge = [0, 0, 0, 0], negativeEdge = [0, 0, 0, 0], positiveShape = [0, 0, 0, 0], negativeShape = [0, 0, 0, 0];
  const startTemperature = [0, 0, 0, 0], windowStart = [0, 0, 0, 0];

  const clearWindow = (w: number): void => {
    windowSeconds[w] = edgeSums[w] = shapeSums[w] = positiveEdge[w] = negativeEdge[w] = positiveShape[w] = negativeShape[w] = 0;
  };
  const addToWindow = (w: number, edge: number, shape: number, seconds: number): void => {
    edgeSums[w] += edge * seconds;
    shapeSums[w] += shape * seconds;
    if (edge >= 10) positiveEdge[w] += seconds;
    if (edge <= -10) negativeEdge[w] += seconds;
    if (shape >= 8) positiveShape[w] += seconds;
    if (shape <= -8) negativeShape[w] += seconds;
    windowSeconds[w] += seconds;
  };
  const closeWindow = (w: number, index: number, temperature: number): void => {
    const stable = Math.abs(temperature - startTemperature[w]) <= 2;
    windows[w].push({
      edge: edgeSums[w] / windowSeconds[w], shape: shapeSums[w] / windowSeconds[w],
      edgeSign: windowSign(stable, positiveEdge[w], negativeEdge[w]),
      shapeSign: windowSign(stable, positiveShape[w], negativeShape[w]),
      start: windowStart[w], frame: Math.round((windowStart[w] + index) / 2),
    });
    clearWindow(w);
    waiting[w] = 1;
  };
  const addSample = (w: number, index: number, seconds: number, inner: number, middle: number, outer: number): void => {
    const temperature = (inner + middle + outer) / 3, edge = inner - outer, shape = middle - (inner + outer) / 2;
    let available = seconds;
    while (available > 1e-9) {
      if (waiting[w] > 1e-9) {
        const skipped = Math.min(waiting[w], available);
        waiting[w] -= skipped;
        available -= skipped;
        continue;
      }
      if (windowSeconds[w] === 0) {
        windowStart[w] = index;
        startTemperature[w] = temperature;
      }
      const used = Math.min(available, 2 - windowSeconds[w]);
      addToWindow(w, edge, shape, used);
      available -= used;
      if (!(windowSeconds[w] < 2 - 1e-9)) closeWindow(w, index, temperature);
    }
  };
  const patternInsight = (w: number, pattern: SurfacePattern, sign: number): LapInsight | null => {
    const all = windows[w];
    const matches = all.filter((window) => window[pattern.sign] === sign);
    if (matches.length < 3 || matches.length < all.length * 0.6) return null;
    const later = all.slice(Math.floor(all.length / 2));
    if (later.filter((window) => window[pattern.sign] === sign).length < later.length * 0.6) return null;
    const average = matches.reduce((sum, window) => sum + window[pattern.value], 0) / matches.length;
    return {
      id: `tire-surface-${pattern.id}-${WHEELS[w]}`,
      category: "tires", severity: "info",
      label: pattern.label,
      detail: `${WHEELS[w]} ${sign > 0 ? pattern.hotterWhenPositive : pattern.hotterWhenNegative} averaged ${(Math.abs(average) * factor).toFixed(1)}${unit} hotter across ${matches.length} separated operating windows — observed thermal pattern, not a camber or pressure diagnosis`,
      occurrencePackets: matches.map((window) => window.start),
      frameIndices: matches.map((window) => window.frame),
    };
  };

  return {
    observe(index: number, seconds: number, active: boolean): void {
      const packet = telemetry[index];
      for (let w = 0; w < 4; w++) {
        const fields = SURFACE_PROFILE_FIELDS[WHEELS[w]];
        const inner = temperatureValue(packet, fields[0]), middle = temperatureValue(packet, fields[1]), outer = temperatureValue(packet, fields[2]);
        if (!active || inner === undefined || middle === undefined || outer === undefined) {
          waiting[w] = 3;
          clearWindow(w);
          continue;
        }
        addSample(w, index, seconds, celsius(inner, packetUnit), celsius(middle, packetUnit), celsius(outer, packetUnit));
      }
    },
    finish(): LapInsight[] {
      const insights: LapInsight[] = [];
      for (let w = 0; w < 4; w++) {
        for (const pattern of SURFACE_PATTERNS) {
          for (const sign of [-1, 1]) {
            const insight = patternInsight(w, pattern, sign);
            if (insight) insights.push(insight);
          }
        }
      }
      return insights;
    },
  };
}
