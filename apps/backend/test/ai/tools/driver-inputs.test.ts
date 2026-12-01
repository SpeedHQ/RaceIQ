import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IRacingSourceFrameEncoder } from "@raceiq/capture-formats/iracing/source-frame";
import { encodeFrameLength, encodeMetaFrame, encodeSparseCaptureFormatFrame } from "@raceiq/capture-formats/session/framing";
import { deleteSession, insertSession, updateSessionRawFile } from "@raceiq/backend-core/db/session-queries";
import { insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { lapEvidenceTools } from "@raceiq/assistant/mastra/tools/lap-evidence";
import { buildChatSystemPrompt } from "@raceiq/assistant/ai/chat-prompt";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../src/games/init";
import { sampleFrame } from "@raceiq/game-iracing/test-support/games/iracing-sdk";
import { z } from "zod";
import { convertAccMotecToPackets } from "@raceiq/game-acc/motec";
import type { LdLog } from "@raceiq/backend-core/motec/ld";
import { driverInputs } from "@raceiq/assistant/ai/driver-inputs";

const trace = z.object({ lapId: z.number(), samples: z.array(z.object({ fraction: z.number(), inputs: z.object({ steering: z.number().nullable(), throttlePct: z.number().nullable(), brakePct: z.number().nullable() }) })) });

initGameAdapters();
initServerGameAdapters();

test("lap chat and paired tool read signed native inputs from replay, preserving zeros, gaps and lap identity", async () => {
  const dir = await mkdtemp(join(tmpdir(), "driver-inputs-"));
  const sessionIds: number[] = [];
  async function record(name: string, distances: number[]) {
    const encoder = new IRacingSourceFrameEncoder();
    const frames = distances.flatMap((d, i) => {
      const f = sampleFrame();
      Object.assign(f.values, { LapDist: d, LapDistPct: d / 100, SessionTick: 100 + i, LapCurrentLapTime: i / 60, SessionTime: 100 + i / 60, Speed: 40 + Math.abs(2 - d), SteeringWheelAngle: d === 1 ? 0.5 : d === 2 ? -0.5 : 0, Throttle: d === 1 ? 0 : 0.75, Brake: 0 });
      if (d === 3) delete f.values.Brake;
      const bytes = encoder.encode(f);
      return [encodeFrameLength(bytes.length), bytes];
    });
    const path = join(dir, `${name}.bin`);
    const header = Buffer.concat([encodeMetaFrame(distances.length), encodeSparseCaptureFormatFrame()]);
    await writeFile(path, Buffer.concat([header, ...frames]));
    const sid = await insertSession("42", "99", "iracing");
    sessionIds.push(sid);
    await updateSessionRawFile(sid, path, "test");
    return insertLap(sid, 3, 90, true, header.length, distances.length, null, null, null, null, null);
  }
  try {
    const a = await record("a", [0, 1, 2, 3, 4]);
    const b = await record("b", [2, 4]);
    const lap = (await getLapById(a))!;
    const prompt = buildChatSystemPrompt({ id: a, lapTime: 90, lapNumber: 3, isValid: true, carId: "42", trackId: "99", gameId: "iracing" }, lap.telemetry, [{ label: "T1", index: 1, distanceStart: 0, distanceEnd: 4 }, { label: "T2", index: 2, distanceStart: 10, distanceEnd: 20 }]);
    expect(prompt).toContain("native signed steering [unit; positive = left]");
    expect(prompt).toContain("turn-in 1.0m: 0.5 rad, 0, 0; apex 2.0m: -0.5 rad, 75, 0; exit 4.0m: 0 rad, 75, 0");
    expect(prompt).toContain("T2: turn-in unavailable; apex unavailable; exit unavailable");
    const requestContext = bindLapScope(undefined, [a, b], "iracing");
    const window = lapEvidenceTools.get_lap_window;
    const args = { lapId: a, referenceLapId: b, range: { start: 0, end: 0.035 }, channels: [], fromPacket: 0 };
    const both = trace.extend({ reference: trace }).parse(await window.execute!(args, { requestContext }));
    const exact = trace.parse(await window.execute!({ lapId: a, packet: 3, channels: [], fromPacket: 0 }, { requestContext }));
    expect(exact.samples[0]?.inputs).toEqual({ steering: 0, throttlePct: 75, brakePct: null });
    expect(both.lapId).toBe(a);
    expect(both.samples.map(s => [s.fraction, s.inputs.steering, s.inputs.throttlePct, s.inputs.brakePct])).toEqual([[0, 0, 75, 0], [0.01, 0.5, 0, 0], [0.02, -0.5, 75, 0], [0.03, 0, 75, null]]);
    expect(both.reference.lapId).toBe(b);
    expect(both.reference.samples.map(s => s.fraction)).toEqual([0.02]);
    const empty = trace.parse(await window.execute!({ ...args, range: { start: 0.1, end: 0.2 } }, { requestContext }));
    expect(empty.samples).toEqual([]);
    const metres = trace.parse(await window.execute!({ lapId: a, metres: { start: 1, end: 1 }, channels: [], fromPacket: 0 }, { requestContext }));
    expect(metres.samples.map(s => s.inputs.steering)).toEqual([0.5]);
  } finally {
    for (const sid of sessionIds) await deleteSession(sid);
    await rm(dir, { recursive: true, force: true });
  }
});

test("MoTeC pedal channels report driver input percentages for percent and fraction units", () => {
  const channel = (name: string, unit: string, value: number) => ({ name, shortName: name, unit, declaredFreq: 60, effectiveFreq: 60, samples: new Float64Array(120).fill(value) });
  const log = (unit: string, throttle: number, brake: number): LdLog => ({
    device: "ADL", date: "", time: "", driver: "", vehicleId: "", venue: "", eventName: "", eventSession: "", eventComment: "", duration: 2,
    channels: [channel("SPEED", "km/h", 100), channel("THROTTLE", unit, throttle), channel("BRAKE", unit, brake)],
  });
  const inputs = (ld: LdLog) => {
    const p = convertAccMotecToPackets(ld, [], { carId: "", trackId: "", carModel: "", trackName: "" }).packets[30]!;
    const { throttlePct, brakePct } = driverInputs(p);
    return { throttlePct, brakePct };
  };
  expect(inputs(log("%", 80, 40))).toEqual({ throttlePct: 80, brakePct: 40 });
  expect(inputs(log("", 0.8, 0.4))).toEqual({ throttlePct: 80, brakePct: 40 });
});
