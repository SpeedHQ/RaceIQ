import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LapInsight } from "./types";
import {
  celsius, CORE_TEMPERATURE_FIELDS, isPressure, PRESSURE_FIELDS, PRIMARY_TEMPERATURE_FIELDS, temperatureValue, WEAR_FIELDS, WHEELS,
  type TireTemperaturePacketUnit,
} from "./tire-channels";

interface PressureWindow {
  seconds: number;
  frame: number;
  pressures: number[];
  temperatures: (number | undefined)[];
}

interface PressureLoss {
  baseline: PressureWindow;
  seconds: number;
  frame: number;
}

function median3(a: number, b: number, c: number): number {
  return a + b + c - Math.min(a, b, c) - Math.max(a, b, c);
}

function medianTemperature(a: number | undefined, b: number | undefined, c: number | undefined): number | undefined {
  return a === undefined || b === undefined || c === undefined ? undefined : median3(a, b, c);
}

function medianWindow(a: PressureWindow, b: PressureWindow, c: PressureWindow): PressureWindow {
  return {
    seconds: b.seconds,
    frame: b.frame,
    pressures: WHEELS.map((_, w) => median3(a.pressures[w], b.pressures[w], c.pressures[w])),
    temperatures: WHEELS.map((_, w) => medianTemperature(a.temperatures[w], b.temperatures[w], c.temperatures[w])),
  };
}

function nativeCompoundChanged(packet: TelemetryPacket, previous: TelemetryPacket): boolean {
  return packet.acc?.tireCompound !== previous.acc?.tireCompound ||
    packet.f1?.actualTyreCompound !== previous.f1?.actualTyreCompound ||
    packet.f1?.tyreCompound !== previous.f1?.tyreCompound;
}

function tyreAgeReset(packet: TelemetryPacket, previous: TelemetryPacket): boolean {
  const age = packet.f1?.tyreAge;
  const previousAge = previous.f1?.tyreAge;
  return age != null && previousAge != null && age < previousAge;
}

function wearReset(packet: TelemetryPacket, previous: TelemetryPacket): boolean {
  for (const field of WEAR_FIELDS) {
    if (Number.isFinite(packet[field]) && Number.isFinite(previous[field]) && previous[field] - packet[field] > 0.05) return true;
  }
  return false;
}

function tiresChanged(packet: TelemetryPacket, previous: TelemetryPacket | undefined): boolean {
  if (!previous) return false;
  return packet.sessionUID !== previous.sessionUID || packet.TyreCompound !== previous.TyreCompound ||
    nativeCompoundChanged(packet, previous) || tyreAgeReset(packet, previous) || wearReset(packet, previous);
}

function hasAllPressures(packet: TelemetryPacket): boolean {
  for (const field of PRESSURE_FIELDS) {
    if (!isPressure(packet[field])) return false;
  }
  return true;
}

/** Pressure drop explained by the tire cooling since the baseline, from the ideal gas law. */
function coolingDrop(w: number, reference: PressureWindow, current: PressureWindow): number {
  const before = reference.temperatures[w], after = current.temperatures[w];
  if (before === undefined || after === undefined) return 0;
  return Math.max(0, (reference.pressures[w] + 14.7) * (before - after) / (before + 273.15));
}

function peerDrop(w: number, reference: PressureWindow, current: PressureWindow): number {
  const next = (w + 1) % 4, opposite = (w + 2) % 4, last = (w + 3) % 4;
  return median3(
    reference.pressures[next] - current.pressures[next],
    reference.pressures[opposite] - current.pressures[opposite],
    reference.pressures[last] - current.pressures[last],
  );
}

function isOwnPressureLoss(w: number, drop: number, reference: PressureWindow, current: PressureWindow): boolean {
  return !(drop < Math.max(2, reference.pressures[w] * 0.08) ||
    drop - peerDrop(w, reference, current) < 1.5 ||
    drop - coolingDrop(w, reference, current) < 1.5);
}

/** Compares steady one-second pressure windows with a recent baseline, the other tires and the tire's own cooling. */
export function createRapidPressureLossScan(telemetry: readonly TelemetryPacket[], packetUnit: TireTemperaturePacketUnit) {
  const history: PressureWindow[] = [];
  const pending: (PressureLoss | undefined)[] = new Array(4);
  const reported = [false, false, false, false];
  const results: (LapInsight | undefined)[] = new Array(4);
  let elapsed = 0, windowSeconds = 0, windowStart = 0;
  const sums = [0, 0, 0, 0], lowest = [Infinity, Infinity, Infinity, Infinity], highest = [-Infinity, -Infinity, -Infinity, -Infinity];
  const temperatureSums = [0, 0, 0, 0], temperatureSeconds = [0, 0, 0, 0];

  const clearWindow = (): void => {
    sums.fill(0);
    lowest.fill(Infinity);
    highest.fill(-Infinity);
    temperatureSums.fill(0);
    temperatureSeconds.fill(0);
    windowSeconds = 0;
  };
  const reset = (): void => {
    history.length = 0;
    pending.fill(undefined);
    reported.fill(false);
    elapsed = 0;
    clearWindow();
  };
  const addToWindow = (packet: TelemetryPacket, seconds: number): void => {
    for (let w = 0; w < 4; w++) {
      const pressure = packet[PRESSURE_FIELDS[w]]!;
      sums[w] += pressure * seconds;
      lowest[w] = Math.min(lowest[w], pressure);
      highest[w] = Math.max(highest[w], pressure);
      const temperature = temperatureValue(packet, CORE_TEMPERATURE_FIELDS[WHEELS[w]]) ?? temperatureValue(packet, PRIMARY_TEMPERATURE_FIELDS[WHEELS[w]]);
      if (temperature === undefined) continue;
      temperatureSums[w] += celsius(temperature, packetUnit) * seconds;
      temperatureSeconds[w] += seconds;
    }
    elapsed += seconds;
    windowSeconds += seconds;
  };
  const windowAverage = (): PressureWindow => ({
    seconds: elapsed,
    frame: windowStart,
    pressures: sums.map((sum) => sum / windowSeconds),
    temperatures: temperatureSums.map((sum, w) => temperatureSeconds[w] >= windowSeconds * 0.9 ? sum / temperatureSeconds[w] : undefined),
  });
  const recentBaseline = (): PressureWindow | undefined =>
    history.length >= 3 && history[2].seconds - history[0].seconds <= 2.1
      ? medianWindow(history[0], history[1], history[2]) : undefined;
  const baselineSpread = (w: number): number => {
    const a = history[0].pressures[w], b = history[1].pressures[w], c = history[2].pressures[w];
    return Math.max(a, b, c) - Math.min(a, b, c);
  };
  const report = (w: number, frame: number, drop: number, pressure: number): void => {
    reported[w] = true;
    const earlier = results[w];
    if (earlier) {
      earlier.frameIndices.push(frame);
      earlier.occurrencePackets.push(frame);
      return;
    }
    results[w] = {
      id: `tire-rapid-pressure-loss-${WHEELS[w]}`, category: "tires", severity: "warning", label: "Rapid Tire Pressure Loss",
      detail: `${WHEELS[w]} pressure fell ${drop.toFixed(1)} psi to ${pressure.toFixed(1)} psi relative to its recent baseline and peer tires, sustained for at least 2 seconds — inspect the tire; cause is not confirmed`,
      frameIndices: [frame], occurrencePackets: [frame],
    };
  };
  const checkWheel = (w: number, current: PressureWindow, baseline: PressureWindow | undefined): void => {
    const started = pending[w];
    const reference = started?.baseline ?? baseline;
    if (!reference || (!started && baselineSpread(w) > 0.75)) return;
    const drop = reference.pressures[w] - current.pressures[w];
    if (!isOwnPressureLoss(w, drop, reference, current)) {
      pending[w] = undefined;
      return;
    }
    const loss = started ?? { baseline: reference, seconds: 0, frame: current.frame };
    loss.seconds += windowSeconds;
    pending[w] = loss;
    if (loss.seconds >= 2 - 1e-9) report(w, loss.frame, drop, current.pressures[w]);
  };
  const closeWindow = (): void => {
    while (history.length && elapsed - history[0].seconds > 8) history.shift();
    if (highest.every((pressure, w) => pressure - lowest[w] <= 1)) {
      const current = windowAverage();
      const baseline = recentBaseline();
      for (let w = 0; w < 4; w++) {
        if (!reported[w]) checkWheel(w, current, baseline);
      }
      history.push(current);
    } else pending.fill(undefined);
    clearWindow();
  };

  return {
    observe(index: number, seconds: number, active: boolean): void {
      const packet = telemetry[index];
      if (!active || !hasAllPressures(packet) || tiresChanged(packet, telemetry[index - 1])) {
        reset();
        return;
      }
      let available = seconds;
      while (available > 1e-9) {
        if (windowSeconds === 0) windowStart = index;
        const used = Math.min(available, 1 - windowSeconds);
        addToWindow(packet, used);
        available -= used;
        if (!(windowSeconds < 1 - 1e-9)) closeWindow();
      }
    },
    finish(): LapInsight[] {
      return results.filter((value): value is LapInsight => !!value);
    },
  };
}
