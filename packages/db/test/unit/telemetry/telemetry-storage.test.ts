import { describe, expect, test } from "bun:test";
import { decompressTelemetry } from "@raceiq/db/telemetry-codec";

const exported = (...lines: string[]): Buffer => Buffer.from(Bun.gzipSync(Buffer.from(lines.join("\n"))));

describe("CSV telemetry of older exports", () => {
  test("reads detailed tire temperatures without turning absent fields into zero", () => {
    const [restored] = decompressTelemetry(exported(
      '{"gameId":"iracing"}',
      "TireTempFL,TireCarcassTempFL,TireCarcassTempLeftFL,TireCarcassTempMiddleFL,TireCarcassTempRightFL,TireSurfaceTempInnerFL,BrakeTempFrontLeft",
      "84,84,82,84,86,,",
    ));

    expect(restored.gameId).toBe("iracing");
    expect(restored.TireTempFL).toBe(84);
    expect(restored.TireCarcassTempFL).toBe(84);
    expect(restored.TireCarcassTempLeftFL).toBe(82);
    expect(restored.TireCarcassTempMiddleFL).toBe(84);
    expect(restored.TireCarcassTempRightFL).toBe(86);
    expect(restored.TireSurfaceTempInnerFL).toBeUndefined();
    expect(restored.BrakeTempFrontLeft).toBeUndefined();
  });

  test("keeps the one saved ACC sample on the first frame and reports later frames as missing", () => {
    const restored = decompressTelemetry(exported('{"gameId":"acc","carId":"1","trackId":"2","acc":{"penaltyTime":1}}', "Speed", "41", "42", "43"));

    expect(restored.map(({ Speed }) => Speed)).toEqual([41, 42, 43]);
    expect(restored.map(({ acc }) => acc?.penaltyTime)).toEqual([1, undefined, undefined]);
    expect(restored.map(({ acc }) => acc === undefined)).toEqual([false, true, true]);
    expect(restored.map(({ gameId, carId, trackId }) => [gameId, carId, trackId])).toEqual(Array(3).fill(["acc", "1", "2"]));
  });

  test("reads punctuation in native track tuple JSON identity", () => {
    const trackId = JSON.stringify(['Brands, "Hatch"', 'GP, "Full"']);
    const [restored] = decompressTelemetry(exported(JSON.stringify({ gameId: "ac-evo", carId: 'Porsche, "992"', trackId }), "Speed", "42"));

    expect(restored.carId).toBe('Porsche, "992"');
    expect(restored.trackId).toBe(trackId);
    expect(JSON.parse(restored.trackId!)).toEqual(['Brands, "Hatch"', 'GP, "Full"']);
    expect(restored.Speed).toBe(42);
  });
});
