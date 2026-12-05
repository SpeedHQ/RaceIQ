import type { PedalUnit, TelemetryPacket } from "@raceiq/shared/telemetry/types";

type Landmark = { label: string; distanceStart: number; distanceEnd: number; apexDistance?: number };
const measured = (value: number | undefined) => Number.isFinite(value) ? value! : null;
const percent = (value: number | undefined, unit: PedalUnit = "fraction") => Number.isFinite(value) ? +(unit === "percent" ? value! : value! * 100).toFixed(2) : null;

export function driverInputs(p: TelemetryPacket) {
  const n = p.nativeInputs;
  if (p.gameId === "fm-2023") return { steering: measured(p.Steer), steeringUnit: "signed byte", throttlePct: percent(p.Accel / 255), brakePct: percent(p.Brake / 255) };
  return { steering: measured(n?.steering), steeringUnit: n?.steeringUnit ?? null, throttlePct: percent(n?.throttle, n?.throttleUnit), brakePct: percent(n?.brake, n?.brakeUnit) };
}

export function cornerInputSummary(packets: readonly TelemetryPacket[], corners: readonly Landmark[]) {
  if (!corners.length || !packets.length) return "\nCorner driver inputs unavailable: no recorded corner landmarks.";
  const origin = packets[0].DistanceTraveled;
  const positive = packets[0].gameId === "fm-2023" ? undefined : packets.find(p => p.nativeInputs)?.nativeInputs?.steeringPositive;
  const lines = [`Measured driver inputs (metres from recording start: native signed steering [unit${positive ? `; positive = ${positive}` : ""}], throttle %, brake %). Turn-in: first steering crossing of 15/127 magnitude in the corner. Apex: recorded apex or interior minimum-speed proxy, not a geometric apex. Exit: corner boundary. Unavailable means not measured.`];
  const format = (p?: TelemetryPacket) => {
    if (!p) return "unavailable";
    const inputs = driverInputs(p);
    return `${(p.DistanceTraveled - origin).toFixed(1)}m: ${inputs.steering ?? "unavailable"} ${inputs.steeringUnit ?? ""}, ${inputs.throttlePct ?? "unavailable"}, ${inputs.brakePct ?? "unavailable"}`;
  };
  let cursor = 0;
  for (const c of corners) {
    while (cursor > 0 && packets[cursor - 1].DistanceTraveled - origin >= c.distanceStart) cursor--;
    while (cursor < packets.length && packets[cursor].DistanceTraveled - origin < c.distanceStart) cursor++;
    const first = cursor;
    let turnIn: TelemetryPacket | undefined, slowest: TelemetryPacket | undefined, apex: TelemetryPacket | undefined;
    for (; cursor < packets.length; cursor++) {
      const p = packets[cursor], d = p.DistanceTraveled - origin;
      if (d > c.distanceEnd) break;
      if (!Number.isFinite(d)) continue;
      const previous = packets[cursor - 1];
      if (!turnIn && previous && d - (previous.DistanceTraveled - origin) <= 5 && Math.abs(previous.Steer) < 15 && Math.abs(p.Steer) >= 15 && driverInputs(previous).steering !== null && driverInputs(p).steering !== null) turnIn = p;
      if (Number.isFinite(p.Speed) && (!slowest || p.Speed < slowest.Speed)) slowest = p;
      if (c.apexDistance !== undefined && Math.abs(d - c.apexDistance) <= 5 && (!apex || Math.abs(d - c.apexDistance) < Math.abs(apex.DistanceTraveled - origin - c.apexDistance))) apex = p;
    }
    const entry = packets[first], last = cursor > first ? packets[cursor - 1] : undefined;
    if (c.apexDistance === undefined && slowest && entry && last && slowest.Speed < entry.Speed && slowest.Speed < last.Speed) apex = slowest;
    const exit = last && c.distanceEnd - (last.DistanceTraveled - origin) <= 5 ? last : undefined;
    lines.push(`${c.label}: turn-in ${format(turnIn)}; apex ${format(apex)}; exit ${format(exit)}`);
  }
  return "\n" + lines.join("\n");
}
