import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { AllWheelStates } from "../physics/vehicle";
import { runSelectedInsightScan, type InsightAccumulator } from "./accumulator";
import { appendInsights, INSIGHT_ORDER, EventRun, midFrame, type LapInsight, type OrderedInsight } from "./types";

const WHEELS = ["FL", "FR", "RL", "RR"] as const;

function plural(count: number): string {
  return count > 1 ? "s" : "";
}

function wheelInsight(
  wheel: typeof WHEELS[number], idPrefix: string, category: LapInsight["category"], critical: boolean, label: string, detail: string, events: [number, number][],
): LapInsight {
  return {
    id: `${idPrefix}-${wheel}`, category, severity: critical ? "critical" : "warning", label, detail,
    frameIndices: midFrame(events), occurrencePackets: events.map(([start]) => start),
  };
}

function drivingInsight(id: string, label: string, detail: string, events: [number, number][], frameIndices: number[]): LapInsight | null {
  if (!events.length) return null;
  return {
    id, category: "driving",
    severity: events.length >= 5 ? "critical" : events.length >= 2 ? "warning" : "info",
    label, detail, frameIndices, occurrencePackets: events.map(([start]) => start),
  };
}

export function createBufferedScan(
  telemetry: readonly TelemetryPacket[],
  physicalSuspensionStroke: boolean,
  wheelStatesEnabled = false,
): InsightAccumulator {
  const overloadRuns = physicalSuspensionStroke ? WHEELS.map(() => new EventRun(0.05)) : undefined;
  const lockRuns = wheelStatesEnabled ? WHEELS.map(() => new EventRun(5 / 60, 0.25)) : undefined;
  const spinRuns = wheelStatesEnabled ? WHEELS.map(() => new EventRun(5 / 60, 0.25)) : undefined;
  const brakeRun = wheelStatesEnabled ? new EventRun(3 / 60, 15 / 60) : undefined;
  const throttleRun = wheelStatesEnabled ? new EventRun(3 / 60, 15 / 60) : undefined;
  const counterRun = new EventRun(3 / 60, 10 / 60);
  const counterEvidence: number[] = [];
  // Calibrate steering/lateral-acceleration sign from loaded turns rather
  // than assuming every game's yaw and steering axes share a convention.
  let alignedTurns = 0;
  let opposedTurns = 0;
  for (const packet of telemetry) {
    if (!Number.isFinite(packet.Speed) || !Number.isFinite(packet.Steer) ||
      !Number.isFinite(packet.AccelerationX) || packet.Speed * 2.23694 < 20 ||
      Math.abs(packet.Steer) <= 20 || Math.abs(packet.AccelerationX) <= 2.5) continue;
    if (packet.Steer * packet.AccelerationX > 0) alignedTurns++;
    else opposedTurns++;
  }
  const steeringLateralSign = alignedTurns >= 6 && alignedTurns >= opposedTurns * 3 ? 1
    : opposedTurns >= 6 && opposedTurns >= alignedTurns * 3 ? -1 : 0;
  let turnSteerSign = 0;
  let turnYawSign = 0;
  let turnLateralSign = 0;
  let lastTurnSteerTime = 0;
  let elapsed = 0;
  let totalDelta = 0;
  let seconds = 0;
  let peakIdx = 0;
  let peakVal = 0;
  let peakRpm = 0;
  let peakGear = 0;

  const overloadInsights = (): LapInsight[] => {
    const insights: LapInsight[] = [];
    overloadRuns?.forEach((run, w) => {
      run.finish();
      const count = run.events.length;
      if (count > 0) insights.push(wheelInsight(WHEELS[w], "susp-overload", "suspension", count >= 3, "Suspension Overload",
        `${WHEELS[w]} reached more than 95% of suspension travel in ${count} zone${plural(count)}`, run.events));
    });
    return insights;
  };
  const rotationInsights = (runs: EventRun[] | undefined, idPrefix: string, label: string, verb: string): LapInsight[] => {
    const insights: LapInsight[] = [];
    runs?.forEach((run, w) => {
      run.finish();
      const count = run.events.length;
      if (count > 0) insights.push(wheelInsight(WHEELS[w], idPrefix, "tires", run.acceptedSeconds >= 1, label,
        `${WHEELS[w]} ${verb} ${count} time${plural(count)}`, run.events));
    });
    return insights;
  };
  const imbalanceInsight = (): LapInsight | null => {
    const avgDelta = totalDelta / seconds;
    if (!(seconds >= 2 && Math.abs(avgDelta) > 0.15)) return null;
    return {
      id: "susp-imbalance", category: "suspension", severity: Math.abs(avgDelta) > 0.25 ? "critical" : "warning",
      label: "Suspension Imbalance",
      detail: `${avgDelta > 0 ? "left" : "right"} side compressed ${(Math.abs(avgDelta) * 100).toFixed(0)}% more during low-lateral-load running; road banking and setup can both contribute`,
      frameIndices: [Math.round(telemetry.length / 2)], occurrencePackets: [],
    };
  };
  /** The frame with the most steering lock among each correction's evidence. Events and evidence share frame order. */
  const strongestCorrectionFrames = (corrections: [number, number][]): number[] => {
    let evidence = 0;
    return corrections.map(([start, end]) => {
      while (counterEvidence[evidence] < start) evidence++;
      let peak = counterEvidence[evidence];
      while (counterEvidence[evidence] <= end) {
        const index = counterEvidence[evidence++];
        if (Math.abs(telemetry[index].Steer) > Math.abs(telemetry[peak].Steer)) peak = index;
      }
      return peak;
    });
  };
  const peakPowerInsight = (): LapInsight | null => peakVal !== 0 ? {
    id: "mech-peak-power", category: "mechanical", severity: "info", label: "Peak Power",
    detail: `${(peakVal / 745.7).toFixed(0)} hp @ ${peakRpm.toFixed(0)} RPM (gear ${peakGear})`, frameIndices: [peakIdx], occurrencePackets: [],
  } : null;

  return {
    observe(index: number, duration: number, previousSeconds: number, wheelState?: AllWheelStates): void {
      const p = telemetry[index];
      if (overloadRuns) {
        const moving = p.Speed > 7;
        const fl = p.NormSuspensionTravelFL, fr = p.NormSuspensionTravelFR;
        const rl = p.NormSuspensionTravelRL, rr = p.NormSuspensionTravelRR;
        overloadRuns[0].feed(index, duration, Number.isFinite(fl) && fl > 0.95 && moving);
        overloadRuns[1].feed(index, duration, Number.isFinite(fr) && fr > 0.95 && moving);
        overloadRuns[2].feed(index, duration, Number.isFinite(rl) && rl > 0.95 && moving);
        overloadRuns[3].feed(index, duration, Number.isFinite(rr) && rr > 0.95 && moving);
        if (duration > 0 && moving && Math.abs(p.AccelerationX) < 1 && Math.abs(p.Steer) < 15 && p.Brake < 25) {
          const left = (fl + rl) / 2, right = (fr + rr) / 2;
          if (Number.isFinite(left) && Number.isFinite(right)) {
            totalDelta += (left - right) * duration;
            seconds += duration;
          }
        }
      }
      if (wheelStatesEnabled && lockRuns && spinRuns && brakeRun && throttleRun && wheelState) {
        const flLock = wheelState.fl.state === "lockup", frLock = wheelState.fr.state === "lockup";
        const rlLock = wheelState.rl.state === "lockup", rrLock = wheelState.rr.state === "lockup";
        const flSpin = wheelState.fl.state === "spin", frSpin = wheelState.fr.state === "spin";
        const rlSpin = wheelState.rl.state === "spin", rrSpin = wheelState.rr.state === "spin";
        lockRuns[0].feed(index, duration, flLock); lockRuns[1].feed(index, duration, frLock);
        lockRuns[2].feed(index, duration, rlLock); lockRuns[3].feed(index, duration, rrLock);
        spinRuns[0].feed(index, duration, flSpin); spinRuns[1].feed(index, duration, frSpin);
        spinRuns[2].feed(index, duration, rlSpin); spinRuns[3].feed(index, duration, rrSpin);
        brakeRun.feed(index, duration, p.Brake >= 30 && (flLock || frLock || rlLock || rrLock));
        throttleRun.feed(index, duration, p.Accel >= 150 && (flSpin || frSpin || rlSpin || rrSpin));
      }
      if (index > 0) {
        if (previousSeconds > 0) elapsed += previousSeconds;
        else turnSteerSign = 0;
      }
      const rotating = p.Speed * 2.23694 >= 20 &&
        Math.abs(p.AngularVelocityY) > 0.15 && Math.abs(p.AccelerationX) > 2.5;
      const yawSign = Math.sign(p.AngularVelocityY);
      const lateralSign = Math.sign(p.AccelerationX);
      if (!rotating || (turnSteerSign && (yawSign !== turnYawSign || lateralSign !== turnLateralSign))) {
        turnSteerSign = 0;
      }
      const steerSign = Math.sign(p.Steer);
      const correcting = rotating && steeringLateralSign !== 0 && turnSteerSign !== 0 &&
        steerSign === -turnSteerSign && Math.abs(p.Steer) > 20 &&
        Math.abs(p.AngularVelocityY) > 0.3 && elapsed - lastTurnSteerTime <= 1;
      counterRun.feed(index, duration, correcting);
      if (correcting && duration > 0) counterEvidence.push(index);
      if (rotating && steeringLateralSign !== 0 && Math.abs(p.Steer) > 35 &&
        steerSign * lateralSign === steeringLateralSign &&
        (turnSteerSign === 0 || steerSign === turnSteerSign)) {
        turnSteerSign = steerSign;
        turnYawSign = yawSign;
        turnLateralSign = lateralSign;
        lastTurnSteerTime = elapsed;
      }
      if (p.Power > peakVal) {
        peakVal = p.Power;
        peakIdx = index;
        peakRpm = p.CurrentEngineRpm;
        peakGear = p.Gear;
      }
    },
    finish(): OrderedInsight[] {
      brakeRun?.finish();
      throttleRun?.finish();
      counterRun.finish();
      const brakeEvents = brakeRun?.events ?? [], throttleEvents = throttleRun?.events ?? [], corrections = counterRun.events;
      const result: OrderedInsight[] = [];
      appendInsights(result, INSIGHT_ORDER.overload, overloadInsights());
      appendInsights(result, INSIGHT_ORDER.imbalance, imbalanceInsight());
      appendInsights(result, INSIGHT_ORDER.lockups, rotationInsights(lockRuns, "tire-lockup", "Wheel Lockup", "locked"));
      appendInsights(result, INSIGHT_ORDER.wheelspin, rotationInsights(spinRuns, "tire-spin", "Wheelspin", "spun"));
      appendInsights(result, INSIGHT_ORDER.brakeTractionLoss, drivingInsight("driving-brake-traction-loss", "Brake Traction Loss",
        `${brakeEvents.length} lockup${plural(brakeEvents.length)} under braking`, brakeEvents, midFrame(brakeEvents)));
      appendInsights(result, INSIGHT_ORDER.throttleTractionLoss, drivingInsight("driving-throttle-traction-loss", "Throttle Traction Loss",
        `${throttleEvents.length} wheelspin event${plural(throttleEvents.length)} under power`, throttleEvents, midFrame(throttleEvents)));
      appendInsights(result, INSIGHT_ORDER.counterSteer, drivingInsight("driving-counter-steer", "Counter-Steer",
        `${corrections.length} steering reversal${plural(corrections.length)} against continuing corner rotation`, corrections, strongestCorrectionFrames(corrections)));
      appendInsights(result, INSIGHT_ORDER.peakPower, peakPowerInsight());
      return result;
    },
  };
}

export function detectBufferedInsights(
  telemetry: readonly TelemetryPacket[],
  dt: readonly number[],
  physicalSuspensionStroke: boolean,
  wheelStates?: readonly AllWheelStates[],
): OrderedInsight[] {
  return runSelectedInsightScan(telemetry, createBufferedScan(telemetry, physicalSuspensionStroke, wheelStates !== undefined), {
    durations: dt,
    wheelStates,
  });
}
