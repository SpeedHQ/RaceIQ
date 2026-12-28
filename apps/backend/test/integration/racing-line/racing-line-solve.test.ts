import { beforeAll, describe, expect, test } from "bun:test";
import { frameDt } from "@raceiq/analysis-core/racing/analysis/laps/frame-time";
import { envelopeLimits, fitGripEnvelope, type GripLapInput } from "@raceiq/analysis-core/racing/analysis/laps/grip-envelope";
import { fittingMask, trackExcursions, wheelsOutside } from "@raceiq/analysis-core/racing/analysis/laps/track-excursions";
import { chooseBasisLaps, racingLineBuildInputFromLaps } from "@raceiq/backend-core/racing-line/build";
import { compareLapToLine, type ReadyRacingLine } from "@raceiq/backend-core/racing-line/compare";
import { solveRacingLine, type RacingLineBuildInput } from "@raceiq/backend-core/racing-line/solve";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { TrackGeometry } from "@raceiq/game-sdk/games/types";
import { forwardStations } from "@raceiq/shared/racing/tracks/racing-line";
import { PersonalRacingLineSchema } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { initServerGameAdapters } from "../../../src/games/init";
import { decodeRacingLineFixture, type DecodedFixture, type DecodedLap } from "../../support/racing-line-captures";

initGameAdapters();
initServerGameAdapters();

const G = 9.80665;
const EXPECTED_CORNERS = 9;

type XZ = { x: number; z: number };

function segmentDistance(p: XZ, a: XZ, b: XZ): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const lengthSquared = dx * dx + dz * dz;
  const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / lengthSquared));
  return Math.hypot(p.x - (a.x + t * dx), p.z - (a.z + t * dz));
}

function polylineDistance(p: XZ, polyline: readonly XZ[]): number {
  let best = Infinity;
  for (let i = 1; i < polyline.length; i++) best = Math.min(best, segmentDistance(p, polyline[i - 1]!, polyline[i]!));
  return best;
}

function sideOfNearestSegment(p: XZ, polyline: readonly XZ[]): number {
  let best = Infinity;
  let side = 0;
  for (let i = 1; i < polyline.length; i++) {
    const a = polyline[i - 1]!;
    const b = polyline[i]!;
    const distance = segmentDistance(p, a, b);
    if (distance < best) {
      best = distance;
      side = Math.sign((b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x));
    }
  }
  return side;
}

function withPackets(packets: readonly TelemetryPacket[], patch: (packet: TelemetryPacket, index: number) => Partial<TelemetryPacket>): TelemetryPacket[] {
  return packets.map((packet, index) => ({ ...packet, ...patch(packet, index) }));
}

function shifted<T extends XZ>(points: readonly T[], dx: number): T[] {
  return points.map((point) => ({ ...point, x: point.x + dx }));
}

function nativeValidityDrops(packets: readonly TelemetryPacket[]): number[] {
  const drops: number[] = [];
  for (let i = 1; i < packets.length; i++) {
    if (packets[i]!.acc?.isValidLap === false && packets[i - 1]!.acc?.isValidLap === true) drops.push(i);
  }
  return drops;
}

describe("personal racing line solve (AC Evo capture)", () => {
  let fixture: DecodedFixture;
  let boundary: TrackGeometry;
  let basis: DecodedLap[];
  let input: RacingLineBuildInput;
  let ready: ReadyRacingLine;
  let longLaps: DecodedLap[];

  const compare = (telemetry: TelemetryPacket[]) => compareLapToLine(ready, { gameId: fixture.gameId, trackId: fixture.trackId, telemetry });

  beforeAll(async () => {
    fixture = await decodeRacingLineFixture("ac-evo");
    boundary = getServerGame(fixture.gameId).trackGeometry!.boundaries(fixture.trackId)!;
    const chosen = chooseBasisLaps(fixture.laps, null);
    basis = chosen.laps;
    const built = racingLineBuildInputFromLaps(fixture.gameId, fixture.trackId, basis, "fixture", chosen.scope);
    if (!("lapIds" in built)) throw new Error(`no build input: ${JSON.stringify(built)}`);
    input = built;
    const line = solveRacingLine(input);
    if (line.status !== "ready") throw new Error(`expected ready, got ${JSON.stringify(line).slice(0, 200)}`);
    ready = line;
    longLaps = fixture.laps.filter((lap) => lap.telemetry.length >= 1000);
  }, 60_000);

  test("solved line is a contract-valid ready line built from the basis laps", () => {
    expect(PersonalRacingLineSchema.safeParse(ready).success).toBe(true);
    expect(ready.line.points.length).toBeGreaterThan(100);
    expect(ready.line.points).toHaveLength(ready.line.distance.length);
    expect(ready.line.points).toHaveLength(ready.line.speed.length);
    expect(ready.line.points).toHaveLength(ready.line.phase.length);
    expect(ready.line.distance[0]).toBe(0);
    expect(ready.predictedLapTime).toBeGreaterThan(30);
    expect(ready.basis.lapIds).toEqual(basis.map((lap) => lap.id));
    expect(ready.basis.lapIds.length).toBeGreaterThanOrEqual(2);
  });

  test("a single clean lap builds a ready racing line", () => {
    const single = basis.slice(0, 1);
    const built = racingLineBuildInputFromLaps(fixture.gameId, fixture.trackId, single, "fixture-one-lap", input.basisScope);
    expect("lapIds" in built).toBe(true);
    if (!("lapIds" in built)) return;
    const line = solveRacingLine(built);
    expect(line.status).toBe("ready");
    if (line.status !== "ready") return;
    expect(line.basis.lapIds).toEqual([single[0]!.id]);
  });

  test("no laps or a track without boundaries cannot be built", () => {
    expect(racingLineBuildInputFromLaps(fixture.gameId, fixture.trackId, [], "fixture", input.basisScope)).toMatchObject({ status: "insufficient-data" });
    expect(racingLineBuildInputFromLaps(fixture.gameId, "no-such-track", basis, "fixture", input.basisScope)).toEqual({ status: "unavailable", reason: "no-track-boundaries" });
  });

  test("line stays inside the track boundaries minus the car margin at every station", () => {
    // Game edges fold back in places; judge sides against the forward-only corridor the solver uses.
    const stations = forwardStations(boundary.leftEdge, boundary.rightEdge, true);
    const corridor = { left: [...stations.left, stations.left[0]!], right: [...stations.right, stations.right[0]!] };
    let notBetween = 0;
    let tightest = Infinity;
    for (const [x, z] of ready.line.points) {
      const point = { x, z };
      if (sideOfNearestSegment(point, corridor.left) * sideOfNearestSegment(point, corridor.right) >= 0) notBetween++;
      tightest = Math.min(tightest, polylineDistance(point, boundary.leftEdge), polylineDistance(point, boundary.rightEdge));
    }
    expect(notBetween).toBe(0);
    expect(tightest).toBeGreaterThanOrEqual(1.2 - 0.05);
  });

  test("envelope fits saturated lateral and braking bins and no bin is physically implausible", () => {
    const { bins, topSpeed } = ready.envelope;
    expect(bins.some((bin) => bin.lateralSource === "saturated" && bin.lateral !== undefined)).toBe(true);
    expect(bins.some((bin) => bin.brakingSource === "saturated" && bin.braking !== undefined)).toBe(true);
    expect(bins.some((bin) => bin.drive !== undefined)).toBe(true);
    for (const bin of bins) {
      for (const value of [bin.lateral, bin.braking, bin.combined]) {
        if (value !== undefined) expect(value).toBeLessThan(6 * G);
      }
    }
    expect(topSpeed).toBeGreaterThan(30);
    expect(Math.max(...ready.line.speed)).toBeLessThanOrEqual(topSpeed + 1e-6);
  });

  test("generator reports the limits the speed profile used, per speed and per corner", () => {
    const limits = envelopeLimits(ready.envelope)!;
    const { generator } = ready;
    expect(generator.limits.map((limit) => limit.speed)).toEqual(ready.envelope.bins.map((bin) => bin.speed));
    for (const limit of generator.limits) {
      expect(limit.lateral).toBeCloseTo(limits.lateral(limit.speed), 2);
      expect(limit.braking).toBeCloseTo(limits.braking(limit.speed), 2);
      expect(limit.drive).toBeCloseTo(limits.drive(limit.speed), 2);
    }
    for (const corner of ready.corners) {
      expect(corner.apexLateral).toBeCloseTo(limits.lateral(corner.apexSpeed), 1);
      expect(corner.entryBraking).toBeCloseTo(limits.braking(corner.entrySpeed), 1);
    }
    const knee = ready.envelope.lateralSlipKnee;
    if (knee !== undefined) expect(knee).toBeGreaterThan(0);
    expect(generator.margin).toBe(1.2);
    expect(generator.frames.used).toBeGreaterThan(0);
    expect(generator.frames.offTrack).toBeGreaterThanOrEqual(0);
  });

  test("acceleration spikes are rejected before binning", () => {
    const clean: GripLapInput[] = basis.map((lap) => ({ packets: lap.telemetry }));
    const spiked: GripLapInput[] = basis.map((lap) => ({
      packets: withPackets(lap.telemetry, (_, index) => (index % 37 === 0 || index % 37 === 1 ? { AccelerationX: 38, AccelerationZ: -38 } : {})),
    }));
    const baseline = fitGripEnvelope(clean, fixture.gameId);
    const withSpikes = fitGripEnvelope(spiked, fixture.gameId);
    const peak = (envelope: typeof baseline, pick: "lateral" | "braking") => Math.max(...envelope.bins.map((bin) => bin[pick] ?? 0));
    expect(peak(withSpikes, "lateral")).toBeLessThan(6 * G);
    expect(peak(withSpikes, "braking")).toBeLessThan(6 * G);
    expect(peak(withSpikes, "lateral")).toBeLessThanOrEqual(peak(baseline, "lateral") * 1.05 + 0.5);
    expect(peak(withSpikes, "braking")).toBeLessThanOrEqual(peak(baseline, "braking") * 1.05 + 0.5);
  });

  test("corner count and one comparison entry per line corner for every basis lap", () => {
    expect(ready.corners).toHaveLength(EXPECTED_CORNERS);
    expect(ready.corners.map((corner) => corner.index)).toEqual(ready.corners.map((_, i) => i + 1));
    for (const corner of ready.corners) {
      expect(corner.entrySpeed).toBeGreaterThan(corner.apexSpeed);
      expect(corner.brakeAt).toBeGreaterThanOrEqual(0);
      expect(corner.apexAt).toBeLessThanOrEqual(ready.line.length);
    }
    for (const lap of basis) {
      const comparison = compare(lap.telemetry);
      expect(comparison.corners.map((corner) => corner.index)).toEqual(ready.corners.map((corner) => corner.index));
      expect(comparison.distance).toHaveLength(lap.telemetry.length);
      expect(comparison.offset.median).toBeLessThan(8);
      expect(comparison.offset.p95).toBeGreaterThanOrEqual(comparison.offset.median);
      expect(comparison.corners.filter((corner) => corner.apexSpeedDelta !== null).length).toBeGreaterThan(0);
    }
  });

  test("deltas follow the sign convention (positive brake/throttle = later, positive speed = faster)", () => {
    const packets = basis[0]!.telemetry;
    const samples = new Set(packets.map((packet) => packet.TimestampMS)).size;
    const seconds = (packets.at(-1)!.TimestampMS - packets[0]!.TimestampMS) / 1000;
    const frames = Math.round(Math.min((25 * packets.length) / samples, (0.4 * packets.length) / seconds));
    const base = compare(packets);
    const later = compare(withPackets(packets, (_, index) => ({
      Brake: packets[Math.max(0, index - frames)]!.Brake,
      Accel: packets[Math.max(0, index - frames)]!.Accel,
    })));
    const quicker = compare(withPackets(packets, (packet) => ({ Speed: packet.Speed * 1.1 })));
    let brakeChecked = 0;
    let throttleChecked = 0;
    for (let k = 0; k < base.corners.length; k++) {
      const b = base.corners[k]!;
      const l = later.corners[k]!;
      const q = quicker.corners[k]!;
      if (b.brakeDelta !== null && l.brakeDelta !== null) {
        expect(l.brakeDelta).toBeGreaterThan(b.brakeDelta);
        brakeChecked++;
      }
      if (b.fullThrottleDelta !== null && l.fullThrottleDelta !== null) {
        expect(l.fullThrottleDelta).toBeGreaterThan(b.fullThrottleDelta);
        throttleChecked++;
      }
      if (b.apexSpeedDelta !== null && q.apexSpeedDelta !== null && b.apexSpeed !== null) {
        expect(q.apexSpeedDelta).toBeGreaterThan(b.apexSpeedDelta + 0.05 * b.apexSpeed);
      }
    }
    expect(brakeChecked).toBeGreaterThan(0);
    expect(throttleChecked).toBeGreaterThan(0);
  });

  test("time delta grows when the same corners take longer", () => {
    const packets = basis[0]!.telemetry;
    const start = packets[0]!.TimestampMS;
    const base = compare(packets);
    const stretched = compare(withPackets(packets, (packet) => ({ TimestampMS: start + (packet.TimestampMS - start) * 1.1 })));
    let checked = 0;
    for (let k = 0; k < base.corners.length; k++) {
      const b = base.corners[k]!.timeDelta;
      const s = stretched.corners[k]!.timeDelta;
      if (b === null || s === null) continue;
      expect(s).toBeGreaterThan(b);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  test("excursion frames agree with native invalid frames; clean basis laps have no mid-lap excursion", () => {
    let nativeDropsSeen = 0;
    for (const lap of longLaps) {
      const { excursions } = compare(lap.telemetry);
      const drops = nativeValidityDrops(lap.telemetry);
      nativeDropsSeen += drops.length;
      for (const drop of drops) {
        const containing = excursions.find((run) => run.startFrame <= drop && drop <= run.endFrame);
        expect(containing, `lap ${lap.id} native invalid frame ${drop}`).toBeDefined();
        expect(containing!.maxWheelsOut).toBeGreaterThanOrEqual(3);
      }
      const length = lap.telemetry.length;
      const checkMidLap = basis.includes(lap) && lap.isValid;
      const midLap = checkMidLap ? excursions.filter((run) => run.startFrame >= 100 && run.endFrame <= length - 100 && run.maxWheelsOut >= 3) : [];
      expect(midLap, `lap ${lap.id} mid-lap excursions`).toEqual([]);
    }
    expect(nativeDropsSeen).toBeGreaterThan(0);
  });

  test("the fit mask excludes every excursion frame of a track-limit lap", () => {
    let excursionFrames = 0;
    for (const lap of longLaps) {
      const wheels = wheelsOutside(lap.telemetry, boundary);
      const dt = frameDt(lap.telemetry);
      const mask = fittingMask(wheels, dt);
      const frames = trackExcursions(wheels, dt)
        .filter((run) => run.maxWheelsOut >= 2)
        .flatMap((run) => Array.from({ length: run.end - run.start + 1 }, (_, k) => run.start + k))
        .filter((i) => wheels.count[i]! >= 2 && !wheels.pit[i]);
      excursionFrames += frames.length;
      expect(frames.filter((i) => mask[i] !== 1)).toEqual([]);
    }
    expect(excursionFrames).toBeGreaterThan(0);
  });

  test("boundaries translated by 50 m are a coordinate mismatch; a 2 m nudge still solves", () => {
    const shift = (dx: number): RacingLineBuildInput => ({
      ...input,
      leftEdge: shifted(input.leftEdge, dx),
      rightEdge: shifted(input.rightEdge, dx),
      pitLane: input.pitLane ? shifted(input.pitLane, dx) : null,
    });
    expect(solveRacingLine(shift(50))).toEqual({ status: "unavailable", reason: "coordinate-mismatch" });
    expect(solveRacingLine(shift(2)).status).toBe("ready");
  });

  test("a key whose only saturated data is braking is insufficient-data with the fitted envelope", () => {
    const noSlip = { TireSlipAngleFL: 0, TireSlipAngleFR: 0, TireSlipAngleRL: 0, TireSlipAngleRR: 0 };
    const noCombined = { TireCombinedSlipFL: 0, TireCombinedSlipFR: 0, TireCombinedSlipRL: 0, TireCombinedSlipRR: 0 };
    const cornering = (packet: TelemetryPacket) => Math.abs(packet.AccelerationX) > Math.abs(packet.AccelerationZ);
    const result = solveRacingLine({
      ...input,
      telemetry: input.telemetry.map((packets) => withPackets(packets, (packet) => (cornering(packet) ? { ...noSlip, ...noCombined } : noSlip))),
    });
    if (result.status !== "insufficient-data") throw new Error(`expected insufficient-data, got ${result.status}`);
    expect(result.reason).toBe("no-saturated-lateral");
    expect(result.envelope?.bins.some((bin) => bin.brakingSource === "saturated")).toBe(true);
    expect(result.envelope?.bins.some((bin) => bin.lateralSource === "saturated")).toBe(false);
  });
});
