import { expect, test } from "bun:test";
import { formatTrackLengthKm } from "../../ui/track/format-track-length";

test("AMS2 track lengths display three decimal places without changing other games", () => {
  const lengthKm = 5.338592773;
  expect(formatTrackLengthKm(lengthKm, "ams2")).toBe("5.339");
  expect(formatTrackLengthKm(4, "ams2")).toBe("4.000");
  expect(formatTrackLengthKm(lengthKm, "acc")).toBe("5.338592773");
  expect(formatTrackLengthKm(lengthKm)).toBe("5.338592773");
  expect(lengthKm).toBe(5.338592773);
});
