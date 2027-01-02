import { expect, test } from "bun:test";
import { renderRadioWav } from "@raceiq/live-engineer/server/radio";
import { WAKE_CHIME } from "../../../src/runtime/wake-chime";

test("the radio can play the wake chime, short, audible and without clipping", () => {
  const rendered = new DataView(renderRadioWav(WAKE_CHIME, { radioStatic: false }));
  let peak = 0;
  for (let offset = 44; offset < rendered.byteLength; offset += 2) peak = Math.max(peak, Math.abs(rendered.getInt16(offset, true)));
  expect(peak).toBeGreaterThan(3_000);
  expect(peak).toBeLessThan(32_767);
  const durationMs = (rendered.byteLength - 44) / rendered.getUint32(28, true) * 1_000;
  expect(durationMs).toBeGreaterThanOrEqual(150);
  expect(durationMs).toBeLessThan(300);
});
