import { lapClockSeconds } from "@raceiq/analysis-core/racing/laps/lap-clock";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { driverInputs } from "./driver-inputs";

interface Sample { seconds: number; speedKmh: number; brakePct: number | null; throttlePct: number | null }
interface Trace { span: number; sample(frac: number): Sample | null }

export function coachingTrace(packets: readonly TelemetryPacket[], lapSeconds: number): Trace | null {
  if (packets.length < 2 || !(lapSeconds > 0)) return null;
  const first = packets[0], last = packets[packets.length - 1];
  const span = last.DistanceTraveled - first.DistanceTraveled;
  if (!(span > 0)) return null;
  // Allow a few missing boundary samples, not a decode-time clock or an incomplete lap.
  const matches = (duration: number) => Math.abs(duration - lapSeconds) <= Math.max(1, lapSeconds * 0.02);
  const lapClock = lapClockSeconds(packets);
  const clocks = [(i: number) => (packets[i].TimestampMS - first.TimestampMS) / 1000, (i: number) => lapClock[i]! - lapClock[0]!];
  const clock = clocks.find(read => matches(read(packets.length - 1)) && packets.every((_, i) => Number.isFinite(read(i)) && (!i || read(i) >= read(i - 1))));
  if (!clock || !packets.every((p, i) => Number.isFinite(p.DistanceTraveled) && (!i || p.DistanceTraveled >= packets[i - 1].DistanceTraveled))) return null;
  const sample = (frac: number) => {
    if (!(frac >= 0 && frac <= 1)) return null;
    const distance = first.DistanceTraveled + frac * span;
    let lo = 0, hi = packets.length - 1;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (packets[mid].DistanceTraveled < distance) lo = mid + 1; else hi = mid; }
    const bi = lo, ai = packets[lo].DistanceTraveled === distance ? lo : Math.max(0, lo - 1), a = packets[ai], b = packets[bi];
    if (clock(bi) - clock(ai) > 1) return null;
    const ratio = a === b ? 0 : (distance - a.DistanceTraveled) / (b.DistanceTraveled - a.DistanceTraveled);
    const mix = (x: number, y: number) => x + (y - x) * ratio;
    const inputA = driverInputs(a), inputB = driverInputs(b);
    const pct = (x: number | null, y: number | null) => x === null || y === null ? null : Math.round(mix(x, y));
    return { seconds: mix(clock(ai), clock(bi)), speedKmh: Math.round(mix(a.Speed, b.Speed) * 36) / 10, throttlePct: pct(inputA.throttlePct, inputB.throttlePct), brakePct: pct(inputA.brakePct, inputB.brakePct) };
  };
  return { span, sample };
}

export function segmentPassage(trace: Trace | null, start: number, end: number) {
  const a = trace?.sample(start), b = trace?.sample(end);
  if (!a || !b || b.seconds <= a.seconds) return null;
  return { seconds: +(b.seconds - a.seconds).toFixed(3), exitKmh: b.speedKmh };
}

export function firstLossWindow(target: Trace, reference: Trace, start: number, end: number) {
  const steps = Math.max(1, Math.ceil((end - start) * target.span / 25));
  let prevA = target.sample(start), prevB = reference.sample(start);
  for (let i = 1; i <= steps; i++) {
    const frac = start + (end - start) * i / steps;
    const a = target.sample(frac), b = reference.sample(frac);
    if (a && b && prevA && prevB) {
      const loss = (a.seconds - prevA.seconds) - (b.seconds - prevB.seconds);
      if (loss >= 0.03) {
        const inputs = ({ speedKmh, brakePct, throttlePct }: typeof a) => ({ speedKmh, brakePct, throttlePct });
        return { fromLapMetres: Math.round((frac - (end - start) / steps) * target.span), toLapMetres: Math.round(frac * target.span), lossSeconds: +loss.toFixed(3), targetEntry: inputs(prevA), referenceEntry: inputs(prevB), targetEnd: inputs(a), referenceEnd: inputs(b) };
      }
    }
    prevA = a; prevB = b;
  }
  return null;
}
