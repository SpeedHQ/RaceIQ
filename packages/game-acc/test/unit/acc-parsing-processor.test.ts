import { expect, test } from "bun:test";
import { ParsingProcessor } from "../../src/processors";
import { makeGraphicsBuf, makePhysicsBuf, makeStaticBuf } from "../support/acc-buffers";

test("open identities resolve once the static page names them and survive a blank page", async () => {
  const events: string[] = [];
  const processor = new ParsingProcessor(
    -1,
    77,
    async (packet, _source, frameTimeMs) => { events.push(`${packet.carId}/${packet.trackId}@${packet.TimestampMS}/${frameTimeMs}`); },
    () => { events.push("parser-input"); return null; },
  );
  const feed = (staticData: Buffer, frameTimeMs: number) =>
    processor.process({ physics: makePhysicsBuf(), graphics: makeGraphicsBuf(), staticData, frameTimeMs });

  await feed(makeStaticBuf({ carModel: "", track: "" }), 100);
  await feed(makeStaticBuf({ carModel: "future_car", track: "future_track" }), 200);
  await feed(makeStaticBuf({ carModel: "", track: "" }), 300);

  expect(events).toEqual([
    "parser-input", "/77@100/100",
    "parser-input", "future_car/77@200/200",
    "parser-input", "future_car/77@300/300",
  ]);
});
