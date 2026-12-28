import { describe, test, expect } from "bun:test";
import { TripletPipeline } from "@raceiq/game-kunos/triplet-pipeline";
import { StatusCheckProcessor } from "../../src/processors";
import type { TripletProcessor } from "@raceiq/game-kunos/triplet-pipeline";
import { GRAPHICS, AC_STATUS } from "@raceiq/capture-formats/acc/structs";

function graphicsBufferWithStatus(status: number): Buffer {
  const g = Buffer.alloc(GRAPHICS.SIZE);
  g.writeInt32LE(status, GRAPHICS.status.offset);
  return g;
}

function emptyTriplet(status: number) {
  return {
    physics: Buffer.alloc(0),
    graphics: graphicsBufferWithStatus(status),
    staticData: Buffer.alloc(0),
  };
}

describe("ACC StatusCheckProcessor", () => {
  test("AC_LIVE passes through", async () => {
    const proc = new StatusCheckProcessor("TEST");
    expect(await proc.process(emptyTriplet(AC_STATUS.AC_LIVE))).toBe(true);
  });

  test("AC_PAUSE passes through (pause must not halt the pipeline)", async () => {
    const proc = new StatusCheckProcessor("TEST");
    expect(await proc.process(emptyTriplet(AC_STATUS.AC_PAUSE))).toBe(true);
  });

  test("AC_OFF halts pipeline (and does not tear reader down)", async () => {
    const proc = new StatusCheckProcessor("TEST");
    expect(await proc.process(emptyTriplet(AC_STATUS.AC_OFF))).toBe(false);
  });

  test("AC_REPLAY halts pipeline", async () => {
    const proc = new StatusCheckProcessor("TEST");
    expect(await proc.process(emptyTriplet(AC_STATUS.AC_REPLAY))).toBe(false);
  });

  test("AC_OFF → AC_LIVE transition resumes pipeline", async () => {
    const proc = new StatusCheckProcessor("TEST");
    expect(await proc.process(emptyTriplet(AC_STATUS.AC_OFF))).toBe(false);
    expect(await proc.process(emptyTriplet(AC_STATUS.AC_LIVE))).toBe(true);
  });
});

class CountingProcessor implements TripletProcessor {
  count = 0;
  async process(): Promise<undefined> {
    this.count++;
    return undefined;
  }
}
describe("ACC TripletPipeline — menu→race resumption (no reader reinit)", () => {
  test("downstream processor runs again after OFF → LIVE without any reconnect", async () => {
    // Regression: StatusCheckProcessor used to call onDisconnect() on AC_OFF,
    // tearing down the TripletAssembler + BufferedKunosMemoryReader. Entering a
    // race afterwards never re-invoked downstream processors because the
    // reader stayed dead. This test proves the pipeline alone is sufficient
    // to resume on status flips — no reinit, no new pipeline instance.
    const pipeline = new TripletPipeline();
    const counter = new CountingProcessor();
    pipeline.register(new StatusCheckProcessor("TEST"), counter);

    // User launches game straight to main menu
    await pipeline.process(emptyTriplet(AC_STATUS.AC_OFF));
    expect(counter.count).toBe(0);

    // User enters a race
    await pipeline.process(emptyTriplet(AC_STATUS.AC_LIVE));
    expect(counter.count).toBe(1);

    // User exits to menu again
    await pipeline.process(emptyTriplet(AC_STATUS.AC_OFF));
    await pipeline.process(emptyTriplet(AC_STATUS.AC_REPLAY));
    expect(counter.count).toBe(1);

    // User enters another race — pipeline still alive
    await pipeline.process(emptyTriplet(AC_STATUS.AC_LIVE));
    await pipeline.process(emptyTriplet(AC_STATUS.AC_PAUSE)); // pause counts as in-race
    await pipeline.process(emptyTriplet(AC_STATUS.AC_LIVE));
    expect(counter.count).toBe(4);
  });
});
