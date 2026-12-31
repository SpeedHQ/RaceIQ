import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { GRAPHICS_EVO, PHYSICS, STATIC_EVO } from "@raceiq/capture-formats/ac-evo/structs";
import { readKunosFrames } from "@raceiq/capture-formats/kunos/dump";
import { unpackTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import { NativeAttributionTracker } from "@raceiq/game-sdk/lap-detection/native-attribution";
import { CapturingDbAdapter, type CapturedLap } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import type { DriverActorBinding, DriverAttributionStint } from "@raceiq/shared/driver-attribution";
import { LapDetectorAcEvo } from "../../src/lap-detector";
import { createAcEvoParserCache, parseAcEvoBuffers } from "../../src/parser";
import { iterateAcEvoRecordingRecords } from "../support/recordings";

const SESSIONS = "packages/test-fixtures/artifacts/sessions";
const V0_6_2 = `${SESSIONS}/session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz`;
const V0_8_0_1 = `${SESSIONS}/ac-evo-unknown-track-session17.bin.gz`;
const V0_10_1 = `${SESSIONS}/ac-evo-eifel-restart-2026-12-12.riqdump.gz`;
const FRAME_MS = 16;
const START_MS = 1_790_000_000_000;
const LOCAL_DRIVER: DriverActorBinding = { gameId: "ac-evo", source: "ac-evo-shared-memory", actorId: "ac-evo-control:local-player", revision: 1 };

interface Pages { physics: Buffer; graphics: Buffer; staticData: Buffer }
interface Edit { pages?: (pages: Pages, index: number) => void; delayMs?: (index: number) => number }

function readPages(path: string): Pages[] {
  if (path.endsWith(".riqdump.gz")) return readKunosFrames("ac-evo", path);
  return [...iterateAcEvoRecordingRecords(gunzipSync(readFileSync(path)))]
    .flatMap((record) => record.kind === "frame" ? [unpackTriplet(record.frame)!] : []);
}

async function replay(recording: readonly Pages[], { pages: edit, delayMs }: Edit = {}): Promise<{ laps: CapturedLap[]; stints: DriverAttributionStint[] }> {
  const db = new CapturingDbAdapter();
  const detector = new LapDetectorAcEvo({ db });
  const tracker = new NativeAttributionTracker();
  const cache = createAcEvoParserCache();
  for (const [index, recorded] of recording.entries()) {
    const pages = edit ? { physics: Buffer.from(recorded.physics), graphics: Buffer.from(recorded.graphics), staticData: Buffer.from(recorded.staticData) } : recorded;
    edit?.(pages, index);
    const atMs = START_MS + index * FRAME_MS + (delayMs?.(index) ?? 0);
    const packet = parseAcEvoBuffers(pages.physics, pages.graphics, pages.staticData, cache, atMs);
    if (!packet) continue;
    tracker.observe(packet, [LOCAL_DRIVER], atMs);
    await detector.feed(packet);
  }
  await detector.finalizeCurrentSession();
  return { laps: db.laps, stints: tracker.stints };
}

const attributionOf = (laps: readonly CapturedLap[], lapTime: number) => laps.find((lap) => lap.lapTime === lapTime)?.driverAttribution;

describe("AC EVO driver attribution of recorded laps", () => {
  let brandsHatch: Pages[];
  let lapEnd: number;
  beforeAll(() => {
    brandsHatch = readPages(V0_6_2);
    lapEnd = brandsHatch.findIndex(({ graphics }) => graphics.readInt32LE(GRAPHICS_EVO.last_laptime_ms.offset) === 98_706);
  });
  const isMidLap = (index: number) => index >= lapEnd - 3_000 && index < lapEnd - 2_000;
  const throughLap = () => brandsHatch.slice(0, lapEnd + 60);

  test("clean 0.6.2 laps are Self and meet at the line", async () => {
    const { laps } = await replay(brandsHatch);
    const first = attributionOf(laps, 98.706);
    const second = attributionOf(laps, 105.477);
    expect([first?.attribution, second?.attribution]).toEqual(["Self", "Self"]);
    expect(first!.source.endMs).toBe(second!.source.startMs);
  }, 60_000);

  test("a clean 0.8.0.1 lap is Self", async () => {
    const { laps } = await replay(readPages(V0_8_0_1));
    expect(attributionOf(laps, 91.662)?.attribution).toBe("Self");
  }, 60_000);

  test("driving on 0.10.1 is Self between pauses", async () => {
    const { stints } = await replay(readPages(V0_10_1));
    const longest = Math.max(...stints.filter((stint) => stint.attribution === "Self").map((stint) => stint.endMs! - stint.startMs));
    expect(longest).toBeGreaterThan(60_000);
    expect(new Set(stints.map((stint) => stint.attribution))).toEqual(new Set(["Self", "Unknown"]));
  }, 60_000);

  test("a capture gap keeps the lap Unknown, mid-lap and exactly at the line", async () => {
    const line = lapEnd - 1 - [...brandsHatch.slice(lapEnd - 9, lapEnd)].reverse()
      .findIndex(({ graphics }) => graphics.readFloatLE(GRAPHICS_EVO.npos.offset) > 0.5) + 1;
    expect(line).toBeLessThan(lapEnd);
    for (const from of [lapEnd - 3_000, line]) {
      const { laps } = await replay(throughLap(), { delayMs: (index) => index >= from ? 3_000 : 0 });
      expect(attributionOf(laps, 98.706)?.attribution).toBe("Unknown");
    }
  }, 60_000);

  test("a spectated car, AI control or an unproven version is never Self", async () => {
    const edits: [string, Edit["pages"]][] = [
      ["spectated", ({ graphics }, index) => { if (isMidLap(index)) graphics.writeUInt32LE(7, GRAPHICS_EVO.focused_car_id_a.offset); }],
      ["AI", ({ physics }, index) => { if (isMidLap(index)) physics.writeInt32LE(1, PHYSICS.isAIControlled.offset); }],
      ["unproven", ({ staticData }) => { if (staticData[STATIC_EVO.ac_evo_version.offset] !== 0) staticData.write("0.11.0\0", STATIC_EVO.ac_evo_version.offset, "latin1"); }],
    ];
    for (const [name, pages] of edits) {
      const lap = attributionOf((await replay(throughLap(), { pages })).laps, 98.706);
      expect([name, lap?.attribution]).not.toEqual([name, "Self"]);
      expect([name, lap === undefined]).toEqual([name, false]);
      if (name === "unproven") expect(lap!.stints.map(({ source, actor }) => [source, actor])).toEqual([["ac-evo-native-unavailable", null]]);
    }
  }, 90_000);
});
