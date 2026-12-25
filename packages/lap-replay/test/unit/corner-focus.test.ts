import { describe, expect, test } from "bun:test";
import { dispatchCornerAction, resolveCornerActionRanges, segmentToDistanceRange, startCornerFocus } from "../../ui/corner-focus";
import type { SpectateSegment, TurnIdentity } from "@raceiq/lap-replay-contracts";
import { fakeController } from "../support/corner-focus";

describe("corner focus", () => {
  test("maps segment fractions to distance with the overview conversion", () => {
    expect(segmentToDistanceRange({ startFrac: 0.25, endFrac: 0.5 }, { maximum: 1000, distanceOrigin: 100 })).toEqual({ start: 150, end: 400 });
    expect(segmentToDistanceRange({ startFrac: 0.5, endFrac: 0.25 }, { maximum: 1000, distanceOrigin: 0 })).toEqual({ start: 250, end: 500 });
    expect(segmentToDistanceRange({ startFrac: 0.2, endFrac: 0.2 }, { maximum: 1000, distanceOrigin: 0 })).toBeNull();
    expect(segmentToDistanceRange({ startFrac: 0, endFrac: 1 }, { maximum: 0, distanceOrigin: 0 })).toBeNull();
  });

  test("uses the latest exit across linked ranges", () => {
    const fake = fakeController();
    const handle = startCornerFocus(fake.controller, { ranges: [{ start: 100, end: 200 }, { start: 120, end: 260 }], loop: false });
    expect(handle?.entry).toBe(100);
    expect(handle?.exit).toBe(260);
  });

  test("returns null when no usable range exists", () => {
    const fake = fakeController();
    expect(startCornerFocus(fake.controller, { ranges: [], loop: false })).toBeNull();
    expect(startCornerFocus(fake.controller, { ranges: [{ start: 5, end: 5 }], loop: false })).toBeNull();
  });
});

describe("corner action ranges", () => {
  const turns: TurnIdentity[] = [
    { key: "turn:1", number: 1, name: "TGR Corner", aliases: ["turn one"] },
    { key: "turn:10", number: 10, name: "Hairpin" },
  ];
  const segments: SpectateSegment[] = [
    { name: "TGR Corner", type: "corner", startFrac: 0.1, endFrac: 0.2 },
    { name: "Hairpin", type: "corner", startFrac: 0.6, endFrac: 0.7 },
  ];
  const scale = { maximum: 1000, distanceOrigin: 0 };

  test("matches roster names and aliases, not substrings", () => {
    const ranges = resolveCornerActionRanges({ action: { cornerKey: "turn:10" }, turns, segments, scale, loop: false });
    expect(ranges).toEqual([{ start: 600, end: 700 }]);
  });

  test("matches segment.number when present", () => {
    const numbered: SpectateSegment[] = [{ number: 1, name: "Anything", type: "corner", startFrac: 0.1, endFrac: 0.2 }];
    expect(resolveCornerActionRanges({ action: { cornerKey: "turn:1" }, turns, segments: numbered, scale, loop: false })).toEqual([{ start: 100, end: 200 }]);
  });

  test("unknown corner or missing geometry refuses instead of seeking", () => {
    expect(resolveCornerActionRanges({ action: { cornerKey: "turn:99" }, turns, segments, scale, loop: false })).toBeNull();
    expect(resolveCornerActionRanges({ action: { cornerKey: "turn:1" }, turns, segments: [{ name: "Other", type: "corner", startFrac: 0, endFrac: 0.1 }], scale, loop: false })).toBeNull();
  });

  test("dispatch drives the controller only when geometry resolves", () => {
    const fake = fakeController();
    expect(dispatchCornerAction(fake.controller, { action: { cornerKey: "turn:99" }, turns, segments, scale, loop: false })).toBeNull();
    const handle = dispatchCornerAction(fake.controller, { action: { cornerKey: "turn:1" }, turns, segments, scale, loop: false });
    expect(handle?.entry).toBe(100);
    expect(fake.calls).toEqual(["seek:100", "play"]);
  });
});
