import { describe, expect, it } from "bun:test";
import type { LiveTelemetryFrameMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { projectRelative } from "../../src/lib/overlay-widgets/relative";
import { makeFrame, makeSchema } from "./helpers";

describe("relative projection", () => {
  it("is unsupported when no native gap channel is defined", () => {
    const acc = makeSchema(["race.race-position", "race.competitor.position"], "acc");
    expect(projectRelative(acc, makeFrame(acc, [2, [1, 2, 3]]))).toEqual({ state: "unsupported" });
    const unavailable = makeSchema([{ id: "timing.gap-ahead-ms", unit: "ms", mappingStatus: "unavailable" }, { id: "timing.gap-behind-ms", unit: "ms", mappingStatus: "unavailable" }]);
    expect(projectRelative(unavailable, makeFrame(unavailable, [1000, 2000]))).toEqual({ state: "unsupported" });
  });

  it("F1: shows the cars directly ahead and behind with native gaps and names", () => {
    const schema = makeSchema(["race.race-position", "race.competitor.position", "race.competitor.driver-name", "timing.competitor.gap-to-ahead"], "f1-2025");
    const frame = makeFrame(schema, [3, [3, 1, 2, 4], ["Me", "Lead", "Second", "Fourth"], [0.8, 0, 1.25, 2.5]]);
    const result = projectRelative(schema, frame);
    expect(result.state).toBe("live");
    if (result.state !== "live") return;
    expect(result.rows.map((row) => [row.role, row.position, row.name, row.gapS])).toEqual([
      ["ahead", 2, "Second", -0.8],
      ["player", 3, "Me", undefined],
      ["behind", 4, "Fourth", 2.5],
    ]);
  });

  it("F1: leader has no ahead row; duplicate player positions or missing position wait", () => {
    const schema = makeSchema(["race.race-position", "race.competitor.position", "timing.competitor.gap-to-ahead"], "f1-2025");
    const leader = projectRelative(schema, makeFrame(schema, [1, [1, 2], [0, 1.5]]));
    expect(leader.state === "live" && leader.rows.map((row) => row.role)).toEqual(["player", "behind"]);
    expect(projectRelative(schema, makeFrame(schema, [2, [1, 2, 2], [0, 1, 2]]))).toEqual({ state: "waiting" });
    expect(projectRelative(schema, makeFrame(schema, [undefined, [1, 2], [0, 1]]))).toEqual({ state: "waiting" });
  });

  it("AC Evo: two role rows, ahead negative, converted from the declared unit; no names", () => {
    const schema = makeSchema([{ id: "timing.gap-ahead-ms", unit: "ms" }, { id: "timing.gap-behind-ms", unit: "ms" }], "ac-evo");
    const result = projectRelative(schema, makeFrame(schema, [1500, 2250]));
    expect(result).toEqual({ state: "live", rows: [
      { key: "ahead", role: "ahead", gapS: -1.5, isPlayer: false },
      { key: "behind", role: "behind", gapS: 2.25, isPlayer: false },
    ] });
    const seconds = makeSchema([{ id: "timing.gap-ahead-ms", unit: "s" }, { id: "timing.gap-behind-ms", unit: "s" }], "ac-evo");
    expect(projectRelative(seconds, makeFrame(seconds, [1.5, undefined]))).toMatchObject({ state: "live", rows: [{ gapS: -1.5 }, { gapS: undefined }] });
    expect(projectRelative(seconds, makeFrame(seconds, [undefined, undefined]))).toEqual({ state: "waiting" });
    const unknownUnit = makeSchema([{ id: "timing.gap-ahead-ms", unit: "laps" }], "ac-evo");
    expect(projectRelative(unknownUnit, makeFrame(unknownUnit, [1]))).toEqual({ state: "waiting" });
  });

  it("iRacing: orders by native relative gap, drops null gaps and pace car, keeps player in place", () => {
    const schema = makeSchema([
      "race.race-position", "race.competitor.position", "race.competitor.driver-name", "race.competitor.is-pace-car", "timing.competitor.relative-gap",
    ], "iracing");
    const frame = makeFrame(schema, [
      5,
      [1, 4, 5, 6, 7, 0, 8],
      ["Far", "Near", "Me", "Behind", "Pace", "Gone", "Back2"],
      [false, false, false, false, true, false, false],
      [-12.5, -1.2, 0, 2.4, 0.1, null, 9.9],
    ]);
    const result = projectRelative(schema, frame);
    expect(result.state).toBe("live");
    if (result.state !== "live") return;
    expect(result.rows.map((row) => [row.name, row.gapS, row.isPlayer])).toEqual([
      ["Far", -12.5, false], ["Near", -1.2, false], ["Me", 0, true], ["Behind", 2.4, false], ["Back2", 9.9, false],
    ]);
  });

  it("iRacing: keeps only the nearest three each side and waits when nothing has a gap", () => {
    const schema = makeSchema(["timing.competitor.relative-gap", "race.competitor.driver-name"], "iracing");
    const gaps = [-5, -4, -3, -2, -1, 1, 2, 3, 4, 5];
    const names = gaps.map((gap) => `car${gap}`);
    const result = projectRelative(schema, makeFrame(schema, [gaps, names]));
    expect(result.state === "live" && result.rows.map((row) => row.gapS)).toEqual([-3, -2, -1, 1, 2, 3]);
    expect(projectRelative(schema, makeFrame(schema, [[null, null], ["a", "b"]]))).toEqual({ state: "waiting" });
    expect(projectRelative(schema, makeFrame(schema, [undefined, undefined]))).toEqual({ state: "waiting" });
  });

  it("withholds channels flagged stale by the resolver", () => {
    const schema = makeSchema([{ id: "timing.gap-ahead-ms", unit: "ms" }], "ac-evo");
    const frame = { ...makeFrame(schema, [1000]), freshness: { 0: "stale" } } as LiveTelemetryFrameMessageV1;
    expect(projectRelative(schema, frame)).toEqual({ state: "waiting" });
  });
});
