import { describe, expect, it } from "bun:test";
import { projectSession } from "../../../ui/lib/overlay-widgets/session";
import { formatClock } from "../../../ui/lib/overlay-widgets/timing-common";
import { makeFrame, makeSchema } from "../../support/overlay-widgets";

describe("session projection", () => {
  it("is unsupported when no remaining-time or laps channel is defined", () => {
    const fm = makeSchema(["session.session-type"], "fm-2023");
    expect(projectSession(fm, makeFrame(fm, ["Race"]))).toEqual({ state: "unsupported" });
    const unavailable = makeSchema([{ id: "timing.session-time-left-ms", unit: "ms", mappingStatus: "unavailable" }]);
    expect(projectSession(unavailable, makeFrame(unavailable, [1000]))).toEqual({ state: "unsupported" });
  });

  it("converts session-time-left-ms to seconds and reads laps channels", () => {
    const schema = makeSchema(["session.session-type", { id: "timing.session-time-left-ms", unit: "ms" }, "timing.total-laps", "timing.lap-number"], "ac-evo");
    expect(projectSession(schema, makeFrame(schema, ["Race", 90_000, 12, 3]))).toEqual({
      state: "live", sessionType: "Race", timeLeftS: 90, lapsRemaining: undefined, totalLaps: 12, lapNumber: 3,
    });
  });

  it("iRacing: seconds channel and laps remaining; individual missing values stay undefined", () => {
    const schema = makeSchema(["session.session-type", { id: "timing.session-time-remain", unit: "s" }, "session.laps-remaining"], "iracing");
    expect(projectSession(schema, makeFrame(schema, [undefined, 3600.7, 20]))).toEqual({
      state: "live", sessionType: undefined, timeLeftS: 3600.7, lapsRemaining: 20, totalLaps: undefined, lapNumber: undefined,
    });
    expect(projectSession(schema, makeFrame(schema, ["Practice", undefined, undefined]))).toMatchObject({ state: "live", sessionType: "Practice", timeLeftS: undefined, lapsRemaining: undefined });
  });

  it("withholds a time channel with an unknown unit and rejects negatives", () => {
    const schema = makeSchema([{ id: "timing.session-time-left-ms", unit: "ticks" }, "timing.total-laps"]);
    expect(projectSession(schema, makeFrame(schema, [5, -1]))).toMatchObject({ timeLeftS: undefined, totalLaps: undefined });
  });

  it("formats clocks", () => {
    expect(formatClock(65.9)).toBe("1:05");
    expect(formatClock(3725)).toBe("1:02:05");
    expect(formatClock(-1)).toBe("—");
    expect(formatClock(undefined)).toBe("—");
  });
});
