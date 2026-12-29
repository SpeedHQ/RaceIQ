import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { appendInsights, EventRun, INSIGHT_ORDER, insightAt, insightsAt, midFrame, type LapInsight, type OrderedInsight } from "./types";
import { runSelectedInsightScan, type InsightAccumulator } from "./accumulator";
import { createRapidPressureLossScan } from "./rapid-pressure-loss";
import { createSurfaceProfileScan } from "./tire-surface-profile";
import {
  celsius, CORE_TEMPERATURE_FIELDS, isPressure, PRESSURE_FIELDS, PRIMARY_TEMPERATURE_FIELDS, temperatureScale, temperatureValue, WEAR_FIELDS, WHEELS,
  type TireTemperaturePacketUnit, type Wheel,
} from "./tire-channels";

type TireTemperatureLayer = "primary" | "core";

interface HeatEvidence {
  hot: EventRun;
  critical: EventRun;
  /** Packet temperature on hot frames, -Infinity elsewhere. */
  values: number[];
}

interface PressurePrefix {
  totals: Float64Array;
  seconds: Float64Array;
  peakIndices: Uint32Array;
}

function activeTireSample(packet: TelemetryPacket): boolean {
  return Number.isFinite(packet.Speed) && packet.Speed * 2.23694 >= 15 &&
    packet.IsRaceOn !== 0 &&
    (!packet.acc?.pitStatus || packet.acc.pitStatus === "out") &&
    !packet.f1?.pitLimiterStatus && !packet.f1?.pitLaneTimerActive;
}

function createHeatEvidence(): HeatEvidence {
  return { hot: new EventRun(10 / 60, 0.5), critical: new EventRun(10 / 60, 0.5), values: [] };
}

function trackHeat(heat: HeatEvidence, index: number, seconds: number, active: boolean, value: number | undefined, packetUnit: TireTemperaturePacketUnit): void {
  const temp = value === undefined ? undefined : celsius(value, packetUnit);
  const hot = active && temp !== undefined && temp > 110;
  heat.hot.feed(index, seconds, hot);
  heat.critical.feed(index, seconds, hot && temp > 130);
  heat.values[index] = hot ? value! : -Infinity;
}

function peakTemperature(heat: HeatEvidence): number {
  let peak = -Infinity;
  for (const [start, end] of heat.hot.events) {
    for (let i = start; i <= end; i++) peak = Math.max(peak, heat.values[i] ?? -Infinity);
  }
  return peak;
}

function overheatInsight(wheel: Wheel, heat: HeatEvidence, core: boolean, packetUnit: TireTemperaturePacketUnit): LapInsight | null {
  heat.hot.finish();
  heat.critical.finish();
  const events = heat.hot.events;
  if (!events.length) return null;
  const { factor, unit } = temperatureScale(packetUnit);
  const limit = 110 * factor + (packetUnit === "fahrenheit" ? 32 : 0);
  return {
    id: `${core ? "tire-core-overheat" : "tire-overheat"}-${wheel}`,
    category: "tires", severity: heat.critical.events.length ? "critical" : "warning",
    label: core ? "Tire Core Overheat" : "Tire Overheat",
    detail: `${wheel}${core ? " core" : ""} exceeded ${limit}${unit} (peak ${peakTemperature(heat).toFixed(0)}${unit})`,
    frameIndices: midFrame(events), occurrencePackets: events.map(([start]) => start),
  };
}

function wearImbalanceInsight(packet: TelemetryPacket | undefined, frame: number): LapInsight | null {
  if (!packet) return null;
  const wears = WEAR_FIELDS.map((field) => packet[field]);
  if (wears.some((value) => value < 0)) return null;
  const most = Math.max(...wears), least = Math.min(...wears);
  const spread = most - least;
  if (!(spread > 0.15)) return null;
  return {
    id: "tire-wear-imbalance", category: "tires", severity: spread > 0.3 ? "critical" : "warning",
    label: "Wear Imbalance",
    detail: `${WHEELS[wears.indexOf(most)]} most worn, ${WHEELS[wears.indexOf(least)]} least (${(spread * 100).toFixed(0)}% spread)`,
    frameIndices: [frame], occurrencePackets: [],
  };
}

export function createTireScan(
  telemetry: readonly TelemetryPacket[],
  packetUnit: TireTemperaturePacketUnit,
  options: {
    primaryTemperature: boolean;
    primaryTemperatureUnit: TireTemperaturePacketUnit;
    separateCoreTemperature?: { packetUnit: TireTemperaturePacketUnit; identity?: "primary" | "separate-core" };
    primaryTemperatureIdentity?: "primary" | "separate-core";
    surfaceProfile: boolean;
    temperatureSplit?: boolean;
    pressureAnalysis: boolean;
    rapidPressureLoss?: readonly LapInsight[];
  },
): InsightAccumulator {
  const primaryHeat = options.primaryTemperature ? WHEELS.map(createHeatEvidence) : undefined;
  const coreHeat = options.separateCoreTemperature ? WHEELS.map(createHeatEvidence) : undefined;
  const coreUnit = options.separateCoreTemperature?.packetUnit ?? packetUnit;
  const trackOverheat = (index: number, seconds: number, active: boolean, packet: TelemetryPacket): void => {
    for (let w = 0; w < 4; w++) {
      if (primaryHeat) trackHeat(primaryHeat[w], index, seconds, active, temperatureValue(packet, PRIMARY_TEMPERATURE_FIELDS[WHEELS[w]]), options.primaryTemperatureUnit);
      if (coreHeat) trackHeat(coreHeat[w], index, seconds, active, temperatureValue(packet, CORE_TEMPERATURE_FIELDS[WHEELS[w]]), coreUnit);
    }
  };
  const separateCore = options.separateCoreTemperature?.identity !== "primary";
  const overheat: LapInsight[] = [], coreOverheat: LapInsight[] = [];
  const addOverheat = (w: number, heat: HeatEvidence[] | undefined, core: boolean, layerUnit: TireTemperaturePacketUnit): void => {
    const insight = heat && overheatInsight(WHEELS[w], heat[w], core, layerUnit);
    if (insight) (core && separateCore ? coreOverheat : overheat).push(insight);
  };
  const finishOverheat = (): void => {
    for (let w = 0; w < 4; w++) {
      addOverheat(w, primaryHeat, options.primaryTemperatureIdentity === "separate-core", options.primaryTemperatureUnit);
      addOverheat(w, coreHeat, separateCore, coreUnit);
    }
  };

  const splitEnabled = !!options.temperatureSplit && (options.primaryTemperature || !!options.separateCoreTemperature);
  const splitFields = options.separateCoreTemperature ? CORE_TEMPERATURE_FIELDS : PRIMARY_TEMPERATURE_FIELDS;
  const splitUnit = options.separateCoreTemperature?.packetUnit ?? options.primaryTemperatureUnit;
  let tempFront = 0, tempRear = 0, tempSeconds = 0, tempEvidence = 0;
  const trackTemperatureSplit = (index: number, seconds: number, packet: TelemetryPacket): void => {
    const fl = temperatureValue(packet, splitFields.FL), fr = temperatureValue(packet, splitFields.FR);
    const rl = temperatureValue(packet, splitFields.RL), rr = temperatureValue(packet, splitFields.RR);
    if (fl === undefined || fr === undefined || rl === undefined || rr === undefined) return;
    const front = (celsius(fl, splitUnit) + celsius(fr, splitUnit)) / 2;
    const rear = (celsius(rl, splitUnit) + celsius(rr, splitUnit)) / 2;
    tempFront += front * seconds;
    tempRear += rear * seconds;
    tempSeconds += seconds;
    tempEvidence = index;
  };
  const temperatureSplitInsight = (): LapInsight | null => {
    const delta = (tempFront - tempRear) / tempSeconds;
    if (!(tempSeconds >= 100 / 60 && Math.abs(delta) >= 12)) return null;
    const { factor, unit } = temperatureScale(splitUnit);
    return {
      id: "tire-temp-split", category: "tires",
      severity: Math.abs(delta) > 22 ? "warning" : "info",
      label: "Front/Rear Temp Split",
      detail: `${delta > 0 ? "front" : "rear"} axle ${(Math.abs(delta) * factor).toFixed(0)}${unit} hotter on average — measured thermal balance, not a setup diagnosis`,
      frameIndices: [tempEvidence], occurrencePackets: [],
    };
  };

  // Running totals per frame, so imbalance can be read up to the first reported loss onset at finish.
  const pressurePrefix: PressurePrefix[] | undefined = options.pressureAnalysis ? [0, 1].map(() => ({
    totals: new Float64Array(telemetry.length),
    seconds: new Float64Array(telemetry.length),
    peakIndices: new Uint32Array(telemetry.length),
  })) : undefined;
  const pressureTotals = [0, 0], pressureSeconds = [0, 0], pressurePeaks = [0, 0], pressurePeakIndex = [0, 0];
  const addPressureDifference = (axle: number, index: number, seconds: number, packet: TelemetryPacket): void => {
    const left = packet[PRESSURE_FIELDS[axle * 2]], right = packet[PRESSURE_FIELDS[axle * 2 + 1]];
    if (!isPressure(left) || !isPressure(right)) return;
    const delta = left - right;
    pressureTotals[axle] += delta * seconds;
    pressureSeconds[axle] += seconds;
    if (Math.abs(delta) > pressurePeaks[axle]) {
      pressurePeaks[axle] = Math.abs(delta);
      pressurePeakIndex[axle] = index;
    }
  };
  const trackPressureImbalance = (prefix: readonly PressurePrefix[], index: number, seconds: number, active: boolean, packet: TelemetryPacket): void => {
    for (let axle = 0; axle < 2; axle++) {
      if (active) addPressureDifference(axle, index, seconds, packet);
      prefix[axle].totals[index] = pressureTotals[axle];
      prefix[axle].seconds[index] = pressureSeconds[axle];
      prefix[axle].peakIndices[index] = pressurePeakIndex[axle];
    }
  };
  const lastFrameBeforeLoss = (axle: number, losses: readonly LapInsight[]): number => {
    const left = `tire-rapid-pressure-loss-${WHEELS[axle * 2]}`, right = `tire-rapid-pressure-loss-${WHEELS[axle * 2 + 1]}`;
    let onset = Infinity;
    for (const loss of losses) {
      if (loss.id === left || loss.id === right) onset = Math.min(onset, ...loss.frameIndices);
    }
    return Math.min(telemetry.length, onset) - 1;
  };
  const pressureImbalanceInsight = (prefix: readonly PressurePrefix[], losses: readonly LapInsight[]): LapInsight | null => {
    const averageDifference = (axle: number, frame: number): number =>
      prefix[axle].seconds[frame] >= 100 / 60 ? prefix[axle].totals[frame] / prefix[axle].seconds[frame] : 0;
    const frontFrame = lastFrameBeforeLoss(0, losses), rearFrame = lastFrameBeforeLoss(1, losses);
    const front = averageDifference(0, frontFrame), rear = averageDifference(1, rearFrame);
    const frontWorst = Math.abs(front) >= Math.abs(rear);
    const delta = frontWorst ? front : rear;
    if (!(Math.abs(delta) >= 1.5)) return null;
    return {
      id: "tire-pressure-imbalance", category: "tires",
      severity: Math.abs(delta) >= 3 ? "critical" : "warning", label: "Tire Pressure Imbalance",
      detail: `${frontWorst ? "front" : "rear"} ${delta > 0 ? "left" : "right"} tire averaged ${Math.abs(delta).toFixed(1)} psi higher — compare pressure histories and cold settings`,
      frameIndices: [frontWorst ? prefix[0].peakIndices[frontFrame] : prefix[1].peakIndices[rearFrame]], occurrencePackets: [],
    };
  };

  const surfaceProfile = options.surfaceProfile ? createSurfaceProfileScan(telemetry, packetUnit) : undefined;
  const pressureLoss = options.pressureAnalysis && !options.rapidPressureLoss ? createRapidPressureLossScan(telemetry, packetUnit) : undefined;
  let finalWear: TelemetryPacket | undefined;

  return {
    observe(index, seconds) {
      const packet = telemetry[index];
      const active = seconds > 0 && activeTireSample(packet);
      finalWear = packet;
      if (splitEnabled && active) trackTemperatureSplit(index, seconds, packet);
      if (pressurePrefix) trackPressureImbalance(pressurePrefix, index, seconds, active, packet);
      surfaceProfile?.observe(index, seconds, active);
      trackOverheat(index, seconds, active, packet);
      pressureLoss?.observe(index, seconds, active);
    },
    finish() {
      finishOverheat();
      const rapidPressureLoss = options.rapidPressureLoss ?? pressureLoss?.finish() ?? [];
      const result: OrderedInsight[] = [];
      appendInsights(result, INSIGHT_ORDER.overheat, overheat);
      appendInsights(result, INSIGHT_ORDER.coreOverheat, coreOverheat);
      appendInsights(result, INSIGHT_ORDER.surfaceProfile, surfaceProfile?.finish());
      appendInsights(result, INSIGHT_ORDER.wearImbalance, wearImbalanceInsight(finalWear, telemetry.length - 1));
      appendInsights(result, INSIGHT_ORDER.tempSplit, temperatureSplitInsight());
      appendInsights(result, INSIGHT_ORDER.rapidPressureLoss, rapidPressureLoss);
      appendInsights(result, INSIGHT_ORDER.pressureImbalance, pressurePrefix && pressureImbalanceInsight(pressurePrefix, rapidPressureLoss));
      return result;
    },
  };
}

function runTireScan(
  telemetry: TelemetryPacket[],
  packetUnit: TireTemperaturePacketUnit,
  options: Parameters<typeof createTireScan>[2],
): OrderedInsight[] {
  return runSelectedInsightScan(telemetry, createTireScan(telemetry, packetUnit, options));
}

export function detectTireOverheat(
  telemetry: TelemetryPacket[],
  packetUnit: TireTemperaturePacketUnit,
  layer: TireTemperatureLayer = "primary",
  identity: "primary" | "separate-core" = "primary",
): LapInsight[] {
  const core = layer === "core";
  const results = runTireScan(telemetry, packetUnit, {
    primaryTemperature: !core,
    primaryTemperatureUnit: packetUnit,
    separateCoreTemperature: core ? { packetUnit, identity } : undefined,
    primaryTemperatureIdentity: identity,
    surfaceProfile: false,
    pressureAnalysis: false,
  });
  return insightsAt(results, identity === "separate-core" ? INSIGHT_ORDER.coreOverheat : INSIGHT_ORDER.overheat);
}

export function detectTireTempSplit(
  telemetry: TelemetryPacket[],
  packetUnit: TireTemperaturePacketUnit,
  layer: TireTemperatureLayer = "primary",
): LapInsight | null {
  const core = layer === "core";
  return insightAt(runTireScan(telemetry, packetUnit, {
    primaryTemperature: !core, primaryTemperatureUnit: packetUnit,
    separateCoreTemperature: core ? { packetUnit } : undefined,
    temperatureSplit: true,
    surfaceProfile: false, pressureAnalysis: false,
  }), INSIGHT_ORDER.tempSplit);
}

export function detectTireSurfaceProfile(
  telemetry: TelemetryPacket[],
  packetUnit: TireTemperaturePacketUnit,
): LapInsight[] {
  return insightsAt(runTireScan(telemetry, packetUnit, {
    primaryTemperature: false, primaryTemperatureUnit: packetUnit,
    surfaceProfile: true, pressureAnalysis: false,
  }), INSIGHT_ORDER.surfaceProfile);
}

export function detectTirePressureImbalance(
  telemetry: TelemetryPacket[],
  rapidPressureLoss: readonly LapInsight[] = [],
): LapInsight | null {
  return insightAt(runTireScan(telemetry, "celsius", {
    primaryTemperature: false, primaryTemperatureUnit: "celsius",
    surfaceProfile: false, pressureAnalysis: true, rapidPressureLoss,
  }), INSIGHT_ORDER.pressureImbalance);
}

export function detectRapidPressureLoss(
  telemetry: TelemetryPacket[],
  packetUnit: TireTemperaturePacketUnit = "celsius",
): LapInsight[] {
  return insightsAt(runTireScan(telemetry, packetUnit, {
    primaryTemperature: false, primaryTemperatureUnit: packetUnit,
    surfaceProfile: false, pressureAnalysis: true,
  }), INSIGHT_ORDER.rapidPressureLoss);
}
