import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join } from "node:path";
import { TELEMETRY_CATALOG } from "@raceiq/shared/telemetry/catalog/data";
import { canonicalizeTelemetryScalar } from "@raceiq/telemetry-core/telemetry/replay/canonicalize";
import { compileTelemetryResolver } from "@raceiq/telemetry-core/telemetry/resolver/compile";
import type { ResolvedValue, SourceObservation } from "@raceiq/shared/telemetry/resolver/contracts";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { wheelSlipRatios } from "@raceiq/analysis-core/racing/analysis/laps/physics/vehicle";

const DEMO_SEMANTIC_IDS = [
  "motion.position-x", "motion.position-z", "motion.speed", "motion.yaw", "motion.pitch", "motion.roll",
  "inputs.accel", "inputs.brake", "inputs.steer", "timing.current-lap",
  "suspension.norm-suspension-travel", "tires.tire-slip-ratio", "tires.normalized-tire-slip-angle", "tires.wheel-rotation-speed", "tire.temperature.surface.representative",
] as const;

const WINDOW_START_SECONDS = 6.5;
const WINDOW_HZ = 60;
const FULL_TURN = 2 * Math.PI;

interface DemoSemanticFrame {
  values: Record<string, unknown>;
  states: Record<string, string>;
  freshness: Record<string, string>;
}

function parseCsv(path: string): TelemetryPacket[] {
  const rows = readFileSync(path, "utf8").trim().split("\n");
  const headers = rows[0].split(",");
  return rows.slice(1).filter(Boolean).map((row) => {
    const values = row.split(",");
    const packet: Record<string, unknown> = { gameId: "fm-2023" };
    for (let index = 0; index < headers.length; index += 1) {
      const field = headers[index];
      if (field === "CarOrdinal" || field === "TrackOrdinal") {
        packet[field === "CarOrdinal" ? "carId" : "trackId"] = values[index];
      } else {
        packet[field] = Number(values[index]);
      }
    }
    return packet as unknown as TelemetryPacket;
  });
}

export function buildDemoFixture(packets: readonly TelemetryPacket[]): DemoSemanticFrame[] {
  const resolver = compileTelemetryResolver(TELEMETRY_CATALOG, { simulator: "fm-2023", requested: DEMO_SEMANTIC_IDS.map((semanticId) => ({ semanticId })) });
  const slots = DEMO_SEMANTIC_IDS.map((semanticId) => resolver.slot(semanticId));
  return packets.map((packet, sequence) => {
    const timestamp = Number.isFinite(packet.TimestampMS) ? packet.TimestampMS : sequence;
    const observation: SourceObservation = { timestamp: { domain: "session", milliseconds: timestamp }, updateSequence: BigInt(sequence) };
    const view = resolver.createFrameView(packet, observation);
    const resolved = view.resolveMany(slots) as readonly ResolvedValue<unknown>[];
    const values: Record<string, unknown> = {};
    const states: Record<string, string> = {};
    const freshness: Record<string, string> = {};
    resolved.forEach((entry) => {
      values[entry.semanticId] = canonicalizeTelemetryScalar(entry.value, entry.semanticId);
      if (entry.state !== "ok") states[entry.semanticId] = entry.state;
      if (entry.freshness !== "fresh") freshness[entry.semanticId] = entry.freshness;
    });
    const slip = wheelSlipRatios(packet);
    values["tires.tire-slip-ratio"] = [slip.fl, slip.fr, slip.rl, slip.rr];
    return { values, states, freshness };
  });
}

const headingChange = (from: number, to: number) => (to - from) - FULL_TURN * Math.round((to - from) / FULL_TURN);
const round = (value: number) => Math.round(value * 10_000) / 10_000;

function blend(id: string, from: unknown, to: unknown, share: number): unknown {
  if (Array.isArray(from) && Array.isArray(to)) return from.map((value, index) => blend(id, value, to[index], share));
  if (typeof from !== "number" || typeof to !== "number") return from;
  return round(from + (id === "motion.yaw" ? headingChange(from, to) : to - from) * share);
}

/** The part of the lap in which the car's heading, and so the camera behind it, makes one full circle: it loops without a turn of the camera. */
export function cutDemoLap(frames: readonly DemoSemanticFrame[]): { hz: number; frames: DemoSemanticFrame[] } {
  const read = (index: number, id: string) => frames[index].values[id] as number;
  const first = frames.findIndex((_, index) => read(index, "timing.current-lap") >= WINDOW_START_SECONDS);
  if (first < 0) throw new Error("Demo lap ends before its window starts");
  let last = first;
  for (let turned = 0; Math.abs(turned) < FULL_TURN; last += 1) {
    if (last + 1 >= frames.length) throw new Error("Demo lap has no full turn after its window starts");
    turned += headingChange(read(last, "motion.yaw"), read(last + 1, "motion.yaw"));
  }
  const cut: DemoSemanticFrame[] = [];
  const start = read(first, "timing.current-lap"), end = read(last, "timing.current-lap");
  for (let index = first, time = start; time < end; time = start + cut.length / WINDOW_HZ) {
    while (read(index + 1, "timing.current-lap") <= time) index += 1;
    const from = frames[index], to = frames[index + 1], at = read(index, "timing.current-lap");
    const share = (time - at) / (read(index + 1, "timing.current-lap") - at);
    const values = Object.fromEntries(Object.entries(from.values).map(([id, value]) => [id, blend(id, value, to.values[id], share)]));
    cut.push({ ...from, values });
  }
  return { hz: WINDOW_HZ, frames: cut };
}

if (import.meta.main) {
  const root = process.cwd();
  const lap = cutDemoLap(buildDemoFixture(parseCsv(join(root, "packages/tooling-data/src/telemetry/fixtures/demo-lap.csv"))));
  writeFileSync(join(root, "apps/client/public/demo-lap.json.gz"), gzipSync(JSON.stringify({ simulator: "fm-2023", ...lap }), { level: 9 }));
  console.log(`Generated ${lap.frames.length} canonical demo frames`);
}
