import { expect, test } from "bun:test";
import { compareEvidence, compareEvidenceSession } from "@raceiq/assistant/ai/compare-evidence";
import { packet } from "@raceiq/telemetry-core/test-support/telemetry/resolver";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";

initGameAdapters();

const equal = { A: 1, B: 1, aMinusB: 0 };
const faster = { A: 3, B: 2, aMinusB: 1 };
const missing = { A: null, B: null, aMinusB: null };
const facts = { fullThrottleDistancePct: equal, brakeOnM: missing, brakeReleaseM: missing, minSpeed: faster, meanAbsSteerPct: equal };

test("only retrieved facts can become advice; unknown, duplicate and unmeasured priorities never reach the driver", async () => {
  const session = compareEvidenceSession({
    pair: { A: { id: 20, lapNumber: 1 }, B: { id: 12, lapNumber: 2 }, seconds: faster, faster: "B", target: "A", speedUnit: "km/h", segments: [{ name: "Hairpin", secondsAMinusB: 0 }, { name: "Exit", secondsAMinusB: null }] },
    rows: [{ name: "Hairpin", type: "corner", timing: equal, facts, cue: { kind: "brake", phase: "entry", changeM: 5, atM: 120 } }, { name: "Exit", type: "straight", timing: missing, facts, cue: null }],
  });
  const focus = ["Unknown", "Exit", "Hairpin", "Hairpin"];
  const read = session.tools.read_compare_segments.execute!;
  await expect(read({ names: [] }, {})).rejects.toThrow("Read the pair first");
  await session.tools.read_compare_pair.execute!({}, {});
  await expect(read({ names: ["Unknown"] }, {})).rejects.toThrow("Unknown segment");
  await read({ names: ["Hairpin"] }, {});
  expect(() => session.render({ focus }, "en")).toThrow("missing retrieved segment evidence");
  await read({ names: ["Exit"] }, {});
  expect(() => session.render({ focus }, "en")).toThrow("Unknown focus segment");
  const report = session.render({ focus: ["Exit", "Hairpin", "Hairpin"] }, "en");
  expect(report.coaching).toEqual([{ targetLap: "A", tip: "Hairpin", detail: "Hairpin: Try braking 5 m later than your current marker. [A→B @ 120 m: Δ +5 m]" }]);
  expect(report.segments[0].deltaSeconds).toBe(0);
  expect(report.segments[1]).not.toHaveProperty("deltaSeconds");
});

const corner = [{ name: "Bend", type: "corner" as const, startFrac: 0, endFrac: 1 }];
function lap(id: number, seconds: number, brakeAt: number, radialOffset: number, phaseAt: number, mirrored = false) {
  const telemetry = Array.from({ length: 91 }, (_, i) => {
    const angle = i * Math.PI / 180;
    const radius = 60 + radialOffset * Math.exp(-((i - phaseAt) ** 2) / 110);
    return packet("acc", { DistanceTraveled: i, Brake: i >= brakeAt && i <= brakeAt + 10 ? 200 : 0, PositionX: 100 + radius * Math.cos(angle), PositionZ: 100 + (mirrored ? -1 : 1) * radius * Math.sin(angle) });
  });
  return { id, gameId: "acc" as const, lapTime: seconds, lapNumber: id, telemetry };
}
async function coaching(a: ReturnType<typeof lap>, b: ReturnType<typeof lap>, mode?: Parameters<typeof compareEvidence>[4]) {
  const session = compareEvidenceSession(compareEvidence(a, b, corner, false, mode));
  await session.tools.read_compare_pair.execute!({}, {});
  await session.tools.read_compare_segments.execute!({ names: [] }, {});
  return session.render({ focus: ["Bend"] }, "en").coaching;
}
for (const [phase, phaseAt] of [["corner entry", 15], ["the geometric apex", 45], ["corner exit", 75]] as const) {
  for (const [offset, direction] of [[1, "wider"], [-1, "tighter"]] as const) {
    test(`matched paths: ${direction} at ${phase}, independent of lap order and track handedness`, async () => {
      for (const mirror of [false, true]) {
        const slow = lap(1, 90, 12, 0, phaseAt, mirror), fast = lap(2, 88, 12, offset, phaseAt, mirror);
        const detail = `Bend: Try a line 1 m ${direction} at ${phase}.`;
        for (const [a, b, target] of [[slow, fast, "A"], [fast, slow, "B"]] as const) {
          const [tip] = await coaching(a, b);
          expect(tip.targetLap).toBe(target);
          expect(tip.detail).toStartWith(`${detail} [${target}→${target === "A" ? "B" : "A"} @ `);
          expect(tip.detail).toEndWith(` m: Δ ${offset > 0 ? "+" : ""}${offset} m]`);
        }
      }
    });
  }
}
test("coaching evidence keeps the forced target lap when lap A is faster", async () => {
  const fast = lap(1, 88, 12, 1, 45), slow = lap(2, 90, 12, 0, 45);
  const [tip] = await coaching(fast, slow, { target: "A", coastCorners: new Set() });
  expect(tip.targetLap).toBe("A");
  expect(tip.detail).toStartWith("Bend: Try a line 1 m tighter at the geometric apex. [A→B @ ");
  expect(tip.detail).toEndWith(" m: Δ -1 m]");
});
test("matched brake onset produces earlier and later cues without positions; clipped, tied and missing events produce none", async () => {
  const slow = lap(1, 90, 12, 0, 45);
  for (const [brakeAt, instruction] of [[17, "later"], [7, "earlier"], [0, null], [100, null]] as const) {
    const fast = lap(2, 88, brakeAt, 0, 45);
    for (const p of [...slow.telemetry, ...fast.telemetry]) p.PositionX = p.PositionZ = 0;
    const result = await coaching(fast, slow);
    expect(result).toEqual(instruction ? [{ tip: "Bend", targetLap: "B", detail: `Bend: Try braking 5 m ${instruction} than your current marker. [B→A @ 12 m: Δ ${instruction === "later" ? "+5" : "-5"} m]` }] : []);
    expect(await coaching({ ...fast, lapTime: 90 }, slow)).toEqual([]);
  }
});
