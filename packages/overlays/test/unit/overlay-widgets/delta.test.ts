import { describe, expect, it } from "bun:test";
import { DELTA_BAR_RANGE_S, deltaBarFraction, projectDelta } from "../../../ui/lib/overlay-widgets/delta";
import { formatSignedSeconds } from "../../../ui/lib/overlay-widgets/timing-common";
import { makeFrame, makeSchema } from "../../support/overlay-widgets";

const schema = makeSchema(["timing.current-lap"]);
const sectors = (overrides: Record<string, number>) => ({ estimatedLap: 90, bestLapTime: 88, deltaToBest: 0, ...overrides }) as never;

describe("delta projection", () => {
  it("waits until context.sectors exists", () => {
    expect(projectDelta(schema, makeFrame(schema, [10]))).toEqual({ state: "waiting" });
  });

  it("projects negative, positive and zero deltas with a centred bar", () => {
    const ahead = projectDelta(schema, makeFrame(schema, [10], { sectors: sectors({ deltaToBest: -1 }) }));
    expect(ahead).toMatchObject({ state: "live", deltaS: -1, tone: "ahead", barFraction: -0.5, bestLapS: 88, estimatedLapS: 90, currentLapS: 10 });
    const behind = projectDelta(schema, makeFrame(schema, [10], { sectors: sectors({ deltaToBest: 0.5 }) }));
    expect(behind).toMatchObject({ deltaS: 0.5, tone: "behind", barFraction: 0.25 });
    const even = projectDelta(schema, makeFrame(schema, [10], { sectors: sectors({ deltaToBest: 0 }) }));
    expect(even).toMatchObject({ deltaS: 0, tone: "even", barFraction: 0 });
  });

  it("projects the previous lap as the reference until a clean lap exists", () => {
    const last = projectDelta(schema, makeFrame(schema, [10], {
      sectors: sectors({ deltaReference: "last", estimatedLap: 100, bestLapTime: 100, deltaToBest: -0.5 } as never),
    }));
    expect(last).toMatchObject({ state: "live", reference: "last", deltaS: -0.5, estimatedLapS: 100, bestLapS: 100 });
  });

  it("clamps the bar and shows no delta without a valid reference lap", () => {
    expect(deltaBarFraction(DELTA_BAR_RANGE_S * 10)).toBe(1);
    expect(deltaBarFraction(-DELTA_BAR_RANGE_S * 10)).toBe(-1);
    const invalid = projectDelta(schema, makeFrame(schema, [undefined], { sectors: sectors({ estimatedLap: 0, deltaToBest: 3 }) }));
    expect(invalid).toMatchObject({ state: "live", deltaS: undefined, estimatedLapS: undefined, tone: "none", barFraction: 0, currentLapS: undefined, bestLapS: 88 });
  });

  it("formats signed deltas", () => {
    expect(formatSignedSeconds(-0.1234)).toBe("-0.123");
    expect(formatSignedSeconds(1.5)).toBe("+1.500");
    expect(formatSignedSeconds(0.0001)).toBe("0.000");
    expect(formatSignedSeconds(undefined)).toBe("—");
  });
});
