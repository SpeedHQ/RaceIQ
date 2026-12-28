import { describe, expect, test } from "bun:test";
import { BrakeCountdownCues, type BrakeCountdownCue } from "../../../ui/lib/overlay-widgets/brake-countdown-audio";

/** Feeds an approach at constant speed in 1/30 s frames; returns each cue with the seconds-to-brake it fired at. */
function approach(cues: BrakeCountdownCues, markerKey: number, fromS: number, speedMps: number): { cue: BrakeCountdownCue; atS: number }[] {
  const fired: { cue: BrakeCountdownCue; atS: number }[] = [];
  for (let seconds = fromS; seconds >= 0; seconds -= 1 / 30) {
    const cue = cues.update(markerKey, seconds * speedMps, speedMps);
    if (cue) fired.push({ cue, atS: seconds });
  }
  return fired;
}

describe("BrakeCountdownCues", () => {
  test("three boops one second apart, then a bleep at the brake point", () => {
    const fired = approach(new BrakeCountdownCues(), 1840, 5, 70);
    expect(fired.map((item) => item.cue)).toEqual(["boop", "boop", "boop", "bleep"]);
    expect(fired.map((item) => Math.round(item.atS))).toEqual([3, 2, 1, 0]);
  });

  test("joining mid-countdown stays silent until the next crossing", () => {
    expect(approach(new BrakeCountdownCues(), 1840, 1.5, 70).map((item) => item.cue)).toEqual(["boop", "bleep"]);
  });

  test("bleeps when the reference moves to the next marker before the brake-point frame arrives", () => {
    const cues = new BrakeCountdownCues();
    for (let seconds = 3.5; seconds > 0.3; seconds -= 1 / 30) cues.update(1840, seconds * 70, 70);
    expect(cues.update(2600, 760, 70)).toBe("bleep");
    expect(cues.update(2600, 755, 70)).toBeNull();
  });

  test("stays silent below pit-lane speed and after a reset", () => {
    const cues = new BrakeCountdownCues();
    expect(approach(cues, 1840, 5, 5)).toEqual([]);
    cues.update(1840, 2.5 * 70, 70);
    cues.reset();
    expect(cues.update(1840, 1.9 * 70, 70)).toBeNull();
  });
});
