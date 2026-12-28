import { expect, test } from "bun:test";
import { streamLapJson } from "../../../src/routes/laps/lap-json-stream";

test.each([0, 1, 64, 65, 200])("a lap with %i packets streams the same JSON it would serialize to", async (count) => {
  const telemetry = Array.from({ length: count }, (_, index) => ({ index, label: `"é${index}` }));
  const details = { id: 48, sectorTimes: null, insights: [{ text: "],{" }], skipped: undefined };
  const body = await new Response(streamLapJson(details, telemetry, ({ index, label }) => ({ index: index * 2, label }))).json();
  expect(body).toEqual({ id: 48, sectorTimes: null, insights: [{ text: "],{" }], telemetry: telemetry.map(({ index, label }) => ({ index: index * 2, label })) });
});
