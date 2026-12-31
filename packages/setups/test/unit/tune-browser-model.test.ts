import { describe, test, expect } from "bun:test";
import { buildRows, rowTrackIds } from "../../ui/tune/browser/buildRows";

const S = { tires:{}, gearing:{}, alignment:{}, antiRollBars:{}, springs:{}, damping:{}, aero:{}, differential:{}, brakes:{} } as any;

describe("buildRows", () => {
  test("tags sources and parses lap time", () => {
    const catalog = [
      { id: "community-1", name: "R8 — henr", author: "henr", category: "circuit", carId: "3951", trackId: JSON.stringify(["Le Mans", ""]), description: "Got 3:48 le mans", settings: S, source: "community", sourceName: "Community" },
    ] as any[];
    const user = [
      { id: 7, name: "My R8", author: "You", category: "circuit", carId: "3951", trackId: null, description: "", settings: S, bestLapTime: null, lapStats: { lapCount: 0, tracks: [] } },
    ];
    const rows = buildRows(catalog, user);
    const c = rows.find(r => r.id === "community-1")!;
    expect(c.source).toBe("community");
    expect(c.lapTimeSec).toBe(228);
    expect(c.lapTimeTrack).toBe("Le Mans");
    const u = rows.find(r => r.key === "user:7")!;
    expect(u.source).toBe("user");
    expect(u.dbId).toBe(7);
    expect(u.lapTimeSec).toBeNull();
  });

  test("uses recorded best lap instead of description claims for user setups", () => {
    const setup = { id: 8, name: "Recorded", author: "You", category: "race", carId: "3951", trackId: null, description: "Got 1:00 le mans", settings: S, lapStats: { lapCount: 0, tracks: [] } };
    const [recorded, unrecorded] = buildRows([], [
      { ...setup, bestLapTime: 92.345 },
      { ...setup, id: 9, bestLapTime: null },
    ]);
    expect(recorded.lapTimeSec).toBe(92.345);
    expect(unrecorded.lapTimeSec).toBeNull();
    expect(unrecorded.lapTimeRaw).toBeNull();
  });

  test("names are looked up for every track a setup was driven on", () => {
    const lapStats = { lapCount: 11, tracks: ["860", "530"].map((trackId) => ({ trackId, lapCount: 5, bestLapTime: null, sectorTimes: null })) };
    const setup = { id: 8, name: "Driven", author: "You", category: "race", carId: "3951", trackId: "860", description: "", settings: S, bestLapTime: null, lapStats };
    expect(rowTrackIds(buildRows([], [setup]))).toEqual(["860", "530"]);
  });
});
