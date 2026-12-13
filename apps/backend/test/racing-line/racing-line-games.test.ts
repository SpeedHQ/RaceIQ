import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@raceiq/db";
import { racingLineCache } from "@raceiq/db/schema";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";
import { getRacingLineCache } from "@raceiq/db/racing-line-cache-queries";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { RACING_LINE_ALGORITHM_VERSION } from "@raceiq/backend-core/racing-line/version";
import { frameDt } from "@raceiq/analysis-core/racing/analysis/laps/frame-time";
import { envelopeLimits, fitGripEnvelope, type GripLapInput } from "@raceiq/analysis-core/racing/analysis/laps/grip-envelope";
import { fittingMask, trackExcursions, wheelsOutside } from "@raceiq/analysis-core/racing/analysis/laps/track-excursions";
import { getServerGame, tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import {
  LapRacingLineComparisonSchema,
  PersonalRacingLineSchema,
  type LapRacingLineComparison,
  type PersonalRacingLine,
} from "@raceiq/shared/racing/tracks/racing-line-contract";
import { forwardStations } from "@raceiq/shared/racing/tracks/racing-line";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { compareLapToLine, type ReadyRacingLine } from "@raceiq/backend-core/racing-line/compare";
import { solveRacingLine } from "@raceiq/backend-core/racing-line/build-worker";
import {
  fetchRacingLine,
  getLapRacingLine,
  importRacingLineFixture,
  pollRacingLine,
  racingLineBuildInput,
  RACING_LINE_FIXTURES,
  type ImportedFixture,
  type RacingLineFixtureName,
} from "../support/racing-line-fixtures";

const G = 9.80665;
const EXPECTED_CORNERS: Partial<Record<RacingLineFixtureName, number>> = { acc: 9, "ac-evo": 9 };
// The AMS2 fixture is reduced to ~10 Hz: stretched frame gaps cross frameDt's 100 ms ceiling
// and a 2 m boundary nudge masks enough frames to empty bins.
const SPARSE_FIXTURES: Partial<Record<RacingLineFixtureName, true>> = { ams2: true };
// No slip channels, so saturation comes from the friction circle and zeroing slip changes nothing.
const NO_SLIP_TELEMETRY: Partial<Record<RacingLineFixtureName, true>> = { ams2: true };
// Valid F1 25 Lusail laps run up to ~1.8 m past the bundled edge through the fast right-handers.
const EDGES_TIGHTER_THAN_NATIVE_LIMITS: Partial<Record<RacingLineFixtureName, true>> = { "f1-2025": true };

type Ready = ReadyRacingLine;
type XZ = { x: number; z: number };

function isReady(line: PersonalRacingLine): line is Ready {
  return line.status === "ready";
}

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

async function lapComparison(gameId: ImportedFixture["gameId"], lapId: number): Promise<LapRacingLineComparison> {
  const response = await getLapRacingLine(gameId, lapId);
  expect(response.status).toBe(200);
  return LapRacingLineComparisonSchema.parse(await response.json());
}

async function longLaps(laps: ImportedFixture["laps"]) {
  const out = [];
  for (const imported of laps) {
    const lap = await getLapById(imported.lapId);
    if (lap && lap.telemetry.length >= 1000) out.push({ imported, lap });
  }
  return out;
}

for (const name of Object.keys(RACING_LINE_FIXTURES) as RacingLineFixtureName[]) {
  describe(`${name} personal racing line`, () => {
    let fixture: ImportedFixture;
    let firstResponse: PersonalRacingLine;
    let ready: Ready;
    let cacheRowBeforeFirstRequest: unknown;

    beforeAll(async () => {
      fixture = await importRacingLineFixture(name);
      cacheRowBeforeFirstRequest = await getRacingLineCache(fixture.gameId, fixture.trackId, fixture.carId);
      firstResponse = await fetchRacingLine(fixture.gameId, fixture.trackId, fixture.carId);
      const line = await pollRacingLine(fixture.gameId, fixture.trackId, fixture.carId);
      if (!isReady(line)) throw new Error(`${name}: expected ready, got ${JSON.stringify(line).slice(0, 200)}`);
      ready = line;
    }, 180_000);

    afterAll(async () => {
      await fixture.dispose();
    });

    test("IC1/B4: first request computes in the background and reaches ready without a restart", async () => {
      expect(cacheRowBeforeFirstRequest).toBeNull();
      expect(firstResponse.status).toBe("computing");
      if (firstResponse.status === "computing") expect(firstResponse.retryAfterMs).toBeGreaterThan(0);
      expect(PersonalRacingLineSchema.safeParse(ready).success).toBe(true);
      expect(ready.line.points.length).toBeGreaterThan(100);
      expect(ready.line.points).toHaveLength(ready.line.distance.length);
      expect(ready.line.points).toHaveLength(ready.line.speed.length);
      expect(ready.line.points).toHaveLength(ready.line.phase.length);
      expect(ready.line.distance[0]).toBe(0);
      expect(ready.predictedLapTime).toBeGreaterThan(30);
      expect(ready.basis.algorithmVersion).toBe(RACING_LINE_ALGORITHM_VERSION);
      expect(ready.basis.lapIds.length).toBeGreaterThanOrEqual(2);
      const row = await getRacingLineCache(fixture.gameId, fixture.trackId, fixture.carId);
      expect(row?.lapSetHash).toBe(ready.basis.lapSetHash);
    });

    test("B1/IC1: line stays inside the track boundaries minus the car margin at every station", () => {
      const boundary = tryGetServerGame(fixture.gameId)?.trackGeometry?.boundaries(fixture.trackId);
      expect(boundary).not.toBeNull();
      // Game edges fold back in places; judge sides against the forward-only corridor the solver uses.
      const stations = forwardStations(boundary!.leftEdge, boundary!.rightEdge, true);
      const corridor = { left: [...stations.left, stations.left[0]!], right: [...stations.right, stations.right[0]!] };
      let notBetween = 0;
      let tightest = Infinity;
      for (const [x, z] of ready.line.points) {
        const point = { x, z };
        if (sideOfNearestSegment(point, corridor.left) * sideOfNearestSegment(point, corridor.right) >= 0) notBetween++;
        tightest = Math.min(tightest, polylineDistance(point, boundary!.leftEdge), polylineDistance(point, boundary!.rightEdge));
      }
      expect(notBetween).toBe(0);
      expect(tightest).toBeGreaterThanOrEqual(1.2 - 0.05);
    });

    test("B2: envelope fits saturated lateral and braking bins and no bin is physically implausible", () => {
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

    test("B10: generator reports the limits the speed profile used, per speed and per corner", () => {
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

    test("B2: acceleration spikes are rejected before binning", async () => {
      const laps = await Promise.all(ready.basis.lapIds.map((id) => getLapById(id)));
      const clean: GripLapInput[] = laps.map((lap) => ({ packets: lap!.telemetry }));
      const spiked: GripLapInput[] = laps.map((lap) => ({
        packets: withPackets(lap!.telemetry, (_, index) => (index % 37 === 0 || index % 37 === 1 ? { AccelerationX: 38, AccelerationZ: -38 } : {})),
      }));
      const baseline = fitGripEnvelope(clean, fixture.gameId);
      const withSpikes = fitGripEnvelope(spiked, fixture.gameId);
      const peak = (envelope: typeof baseline, pick: "lateral" | "braking") => Math.max(...envelope.bins.map((bin) => bin[pick] ?? 0));
      expect(peak(withSpikes, "lateral")).toBeLessThan(6 * G);
      expect(peak(withSpikes, "braking")).toBeLessThan(6 * G);
      expect(peak(withSpikes, "lateral")).toBeLessThanOrEqual(peak(baseline, "lateral") * 1.05 + 0.5);
      expect(peak(withSpikes, "braking")).toBeLessThanOrEqual(peak(baseline, "braking") * 1.05 + 0.5);
    });

    test("B6/IC2: corner count and one comparison entry per line corner for every basis lap", async () => {
      const expected = EXPECTED_CORNERS[name];
      if (expected !== undefined) expect(ready.corners).toHaveLength(expected);
      else expect(ready.corners.length).toBeGreaterThanOrEqual(3);
      expect(ready.corners.map((corner) => corner.index)).toEqual(ready.corners.map((_, i) => i + 1));
      for (const corner of ready.corners) {
        expect(corner.entrySpeed).toBeGreaterThan(corner.apexSpeed);
        expect(corner.brakeAt).toBeGreaterThanOrEqual(0);
        expect(corner.apexAt).toBeLessThanOrEqual(ready.line.length);
      }
      for (const lapId of ready.basis.lapIds) {
        const comparison = await lapComparison(fixture.gameId, lapId);
        if (comparison.status !== "ready") throw new Error(`lap ${lapId}: ${comparison.status}`);
        expect(comparison.basisLapSetHash).toBe(ready.basis.lapSetHash);
        expect(comparison.corners.map((corner) => corner.index)).toEqual(ready.corners.map((corner) => corner.index));
        const lap = await getLapById(lapId);
        expect(comparison.distance).toHaveLength(lap!.telemetry.length);
        expect(comparison.offset.median).toBeLessThan(8);
        expect(comparison.offset.p95).toBeGreaterThanOrEqual(comparison.offset.median);
        const measured = comparison.corners.filter((corner) => corner.apexSpeedDelta !== null);
        expect(measured.length).toBeGreaterThan(0);
      }
    });

    test("B6: deltas follow the sign convention (positive brake/throttle = later, positive speed = faster)", async () => {
      const lapId = ready.basis.lapIds[0]!;
      const lap = await getLapById(lapId);
      const base = compareLapToLine(ready, { gameId: fixture.gameId, trackId: fixture.trackId, telemetry: lap!.telemetry });
      const packets = lap!.telemetry;
      const samples = new Set(packets.map((packet) => packet.TimestampMS)).size;
      const seconds = (packets.at(-1)!.TimestampMS - packets[0]!.TimestampMS) / 1000;
      const frames = Math.round(Math.min((25 * packets.length) / samples, (0.4 * packets.length) / seconds));
      const laterPedals = withPackets(packets, (_, index) => ({
        Brake: packets[Math.max(0, index - frames)]!.Brake,
        Accel: packets[Math.max(0, index - frames)]!.Accel,
      }));
      const faster = withPackets(packets, (packet) => ({ Speed: packet.Speed * 1.1 }));
      const later = compareLapToLine(ready, { gameId: fixture.gameId, trackId: fixture.trackId, telemetry: laterPedals });
      const quicker = compareLapToLine(ready, { gameId: fixture.gameId, trackId: fixture.trackId, telemetry: faster });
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

    test.skipIf(SPARSE_FIXTURES[name] === true)("B6: time delta grows when the same corners take longer", async () => {
      const lap = await getLapById(ready.basis.lapIds[0]!);
      const packets = lap!.telemetry;
      const start = packets[0]!.TimestampMS;
      const slower = withPackets(packets, (packet) => ({ TimestampMS: start + (packet.TimestampMS - start) * 1.1 }));
      const base = compareLapToLine(ready, { gameId: fixture.gameId, trackId: fixture.trackId, telemetry: packets });
      const stretched = compareLapToLine(ready, { gameId: fixture.gameId, trackId: fixture.trackId, telemetry: slower });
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

    test("B7: solving the imported key on the main thread stays under 2 s", async () => {
      const input = await racingLineBuildInput(fixture.gameId, fixture.trackId, fixture.carId);
      const started = performance.now();
      const solved = solveRacingLine(input);
      expect(performance.now() - started).toBeLessThan(2000);
      expect(solved.status).toBe("ready");
    });

    test("B9: excursion frames agree with native invalid frames; clean laps have no mid-lap excursion", async () => {
      let nativeDropsSeen = 0;
      for (const { imported, lap } of await longLaps(fixture.laps)) {
        const comparison = await lapComparison(fixture.gameId, imported.lapId);
        if (comparison.status !== "ready") continue;
        const drops = name === "ac-evo" ? nativeValidityDrops(lap.telemetry) : [];
        nativeDropsSeen += drops.length;
        for (const drop of drops) {
          const containing = comparison.excursions.find((run) => run.startFrame <= drop && drop <= run.endFrame);
          expect(containing, `lap ${imported.lapId} native invalid frame ${drop}`).toBeDefined();
          expect(containing!.maxWheelsOut).toBeGreaterThanOrEqual(3);
        }
        const checkMidLap = ready.basis.lapIds.includes(imported.lapId) && imported.isValid && !EDGES_TIGHTER_THAN_NATIVE_LIMITS[name];
        const length = lap.telemetry.length;
        const midLap = checkMidLap ? comparison.excursions.filter((run) => run.startFrame >= 100 && run.endFrame <= length - 100 && run.maxWheelsOut >= 3) : [];
        expect(midLap, `lap ${imported.lapId} mid-lap excursions`).toEqual([]);
      }
      if (name === "ac-evo") expect(nativeDropsSeen).toBeGreaterThan(0);
    });

    test("B9/D4: the fit mask excludes every excursion frame of a track-limit lap", async () => {
      const boundary = getServerGame(fixture.gameId).trackGeometry!.boundaries(fixture.trackId)!;
      let excursionFrames = 0;
      for (const { lap } of await longLaps(fixture.laps)) {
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
      if (name === "ac-evo") expect(excursionFrames).toBeGreaterThan(0);
    });

    test("B10: wheel count over a 7,000-frame lap runs in under 50 ms", async () => {
      const lap = await getLapById(ready.basis.lapIds[0]!);
      const boundary = getServerGame(fixture.gameId).trackGeometry!.boundaries(fixture.trackId)!;
      const packets: TelemetryPacket[] = [];
      while (packets.length < 7000) packets.push(...lap!.telemetry);
      packets.length = 7000;
      wheelsOutside(packets, boundary);
      const runs = Array.from({ length: 5 }, () => {
        const started = performance.now();
        wheelsOutside(packets, boundary);
        return performance.now() - started;
      });
      expect(Math.min(...runs)).toBeLessThan(50);
    });

    test.skipIf(SPARSE_FIXTURES[name] === true)("B5: boundaries translated by 50 m return unavailable/coordinate-mismatch", async () => {
      const input = await racingLineBuildInput(fixture.gameId, fixture.trackId, fixture.carId);
      const moved = solveRacingLine({
        ...input,
        leftEdge: shifted(input.leftEdge, 50),
        rightEdge: shifted(input.rightEdge, 50),
        pitLane: input.pitLane ? shifted(input.pitLane, 50) : null,
      });
      expect(moved).toEqual({ status: "unavailable", reason: "coordinate-mismatch" });
      const nudged = solveRacingLine({
        ...input,
        leftEdge: shifted(input.leftEdge, 2),
        rightEdge: shifted(input.rightEdge, 2),
        pitLane: input.pitLane ? shifted(input.pitLane, 2) : null,
      });
      expect(nudged.status).toBe("ready");
    });

    test.skipIf(NO_SLIP_TELEMETRY[name] === true)("B3: a key whose only saturated data is braking is insufficient-data with the fitted envelope", async () => {
      const input = await racingLineBuildInput(fixture.gameId, fixture.trackId, fixture.carId);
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

    test("cache row is reused without a rebuild while the lap set is unchanged, and a stale algorithm version recomputes", async () => {
      const before = await getRacingLineCache(fixture.gameId, fixture.trackId, fixture.carId);
      expect(before).not.toBeNull();
      const svgPath = join(resolveDataDir(), before!.filePath);
      writeFileSync(svgPath, readFileSync(svgPath, "utf8").replace(/"predictedLapTime":[^,}]+/, '"predictedLapTime":1234.5'));
      const served = await fetchRacingLine(fixture.gameId, fixture.trackId, fixture.carId);
      expect(served.status).toBe("ready");
      expect(served.status === "ready" && served.predictedLapTime).toBe(1234.5);
      const after = await getRacingLineCache(fixture.gameId, fixture.trackId, fixture.carId);
      expect(after?.computedAt).toBe(before!.computedAt);
      expect(readFileSync(svgPath, "utf8")).toContain('"predictedLapTime":1234.5');

      await db.update(racingLineCache).set({ algorithmVersion: RACING_LINE_ALGORITHM_VERSION - 1 }).where(eq(racingLineCache.trackId, fixture.trackId)).run();
      const stale = await fetchRacingLine(fixture.gameId, fixture.trackId, fixture.carId);
      expect(stale.status).toBe("computing");
      const rebuilt = await pollRacingLine(fixture.gameId, fixture.trackId, fixture.carId);
      if (!isReady(rebuilt)) throw new Error("expected rebuilt line to be ready");
      expect(rebuilt.basis.algorithmVersion).toBe(RACING_LINE_ALGORITHM_VERSION);
      expect(rebuilt.predictedLapTime).not.toBe(1234.5);
      ready = rebuilt;
    });
  });
}
