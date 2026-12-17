import { expect, test } from "bun:test";
import { createDevSpeechTextResolver } from "../../ui/dev/dev-live-tts";

const resolver = createDevSpeechTextResolver({
  qwenClips: [{ segmentId: "spotter.car-left", spokenText: "Car left" }, { segmentId: "number.one", spokenText: " one " }, { segmentId: "blank", spokenText: " " }],
  fullLines: [{ lineId: "line.box", spokenText: "Box this lap" }],
  oracles: [{ oracleId: "oracle.pace", text: "Setting race pace" }],
});

test("resolves clip, full-line and oracle text from the catalog", () => {
  expect(resolver.segments(["spotter.car-left"])).toBe("Car left");
  expect(resolver.fullLine("line.box")).toBe("Box this lap");
  expect(resolver.oracle("oracle.pace")).toBe("Setting race pace");
});

test("chained segments join their spoken text in order", () => {
  expect(resolver.segments(["spotter.car-left", "number.one"])).toBe("Car left one");
});

test("lines lacking text resolve to null instead of speaking a partial line", () => {
  expect(resolver.segments(["spotter.car-left", "missing"])).toBeNull();
  expect(resolver.segments(["blank"])).toBeNull();
  expect(resolver.segments([])).toBeNull();
  expect(resolver.fullLine("missing")).toBeNull();
  expect(createDevSpeechTextResolver(null).oracle("oracle.pace")).toBeNull();
});
