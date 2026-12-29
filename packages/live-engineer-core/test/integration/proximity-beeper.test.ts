import { expect, test } from "bun:test";
import { ProximityBeeper } from "../../src/proximity-beeper";
import { car, FASTEST_MS, positions } from "../support/proximity-radar";

test("beeper stops when radar frames stop arriving", async () => {
  let now = 0;
  const pans: number[] = [];
  const beeper = new ProximityBeeper((pan) => pans.push(pan), () => now);
  try {
    beeper.update(positions([car(0, 1, "close")]));
    now = 10_000;
    await Bun.sleep(FASTEST_MS * 2);
    expect(pans).toHaveLength(1);
  } finally {
    beeper.reset();
  }
});
