import { afterAll, expect, test } from "bun:test";
import { registerGame } from "@raceiq/shared/games/registry";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import { CapturingDbAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { acEvoServerAdapter } from "@raceiq/game-ac-evo";
import { LapDetectorAcEvo } from "@raceiq/game-ac-evo/lap-detector";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { alignLapSet, type AlignmentLapInput } from "@raceiq/analysis-core/racing/laps/alignment/build";

registerGame(acEvoServerAdapter);
registerServerGame(acEvoServerAdapter);
afterAll(() => stopMaintenanceTasks());

const FIXTURE = "packages/test-fixtures/artifacts/sessions/ac-evo-unknown-track-session17.bin.gz";
const extent = (values: ArrayLike<number>) => {
  const finite = Array.from(values).filter(Number.isFinite);
  return Math.max(...finite) - Math.min(...finite);
};

test("AC Evo completed valid and invalid laps retain their map beside a positive-duration session tail", async () => {
  const state = acEvoServerAdapter.createParserState!();
  const packets = [...iterateSessionCaptureRecords(Buffer.from(gunzipSync(readFileSync(FIXTURE))))]
    .flatMap(record => {
      const packet = record.kind === "frame" ? acEvoServerAdapter.tryParse(record.frame, state) : null;
      return packet ? [packet] : [];
    });
  const db = new CapturingDbAdapter();
  const detector = new LapDetectorAcEvo({ db });
  // Use source-array indices as the detector's opaque offsets, so each saved
  // window can be recovered without rewriting the immutable native fixture.
  for (let index = 0; index < packets.length; index++) await detector.feed(packets[index]!, index);
  await detector.flushIncompleteLap();
  expect(db.laps.map(lap => [lap.lapNumber, lap.isValid, lap.invalidReason])).toEqual([
    [1, false, "outlap"], [2, false, "track limits"], [3, false, "incomplete"],
  ]);
  const inputs: AlignmentLapInput[] = db.laps.map((lap, index) => ({
    lapId: index + 1, lapNumber: lap.lapNumber, lapTime: lap.lapTime,
    isValid: lap.isValid, invalidReason: lap.invalidReason,
    telemetry: packets.slice(lap.rawByteOffset!, lap.rawByteOffset! + lap.rawFrameCount),
  }));
  const [valid, invalid, tail] = inputs;
  expect(tail!.lapTime).toBeGreaterThan(0);
  expect(tail!.lapTime).toBeCloseTo(86.269);
  for (const laps of [[valid!, invalid!, tail!], [invalid!, tail!], [tail!, invalid!]]) {
    const set = alignLapSet(laps, { gridStepMeters: 1 });
    const expectedReference = laps.includes(valid!) ? valid! : invalid!;
    expect(set.referenceLapId).toBe(expectedReference.lapId);
    expect(set.nominalSpanMeters).toBeGreaterThan(4000);
    expect(set.laps.map(lap => lap.lapId)).toEqual(laps.map(lap => lap.lapId));
    const trace = set.laps.find(lap => lap.lapId === invalid!.lapId)!;
    expect(extent(trace.positionX)).toBeGreaterThan(extent(invalid!.telemetry.map(packet => packet.PositionX)) * 0.99);
    expect(extent(trace.positionZ)).toBeGreaterThan(extent(invalid!.telemetry.map(packet => packet.PositionZ)) * 0.99);
  }
  const alone = alignLapSet([tail!], { gridStepMeters: 1 });
  expect(alone.referenceLapId).toBe(tail!.lapId);
  expect(alone.nominalSpanMeters).toBeGreaterThan(500);
  expect(alone.nominalSpanMeters).toBeLessThan(700);
  expect(extent(alone.laps[0]!.positionX)).toBeLessThan(500);
}, { timeout: 60000 });
