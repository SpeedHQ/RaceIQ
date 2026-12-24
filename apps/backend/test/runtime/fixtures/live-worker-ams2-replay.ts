import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { readAMS2DumpFramesFromBuffer } from "@raceiq/capture-formats/ams2/dump";
import { AMS2_FRAME_HEADER_SIZE } from "@raceiq/game-ams2/frame";

const CAPTURE = "packages/test-fixtures/artifacts/sessions/ams2-race-pit-stop.bin.gz";
/** Menus, the grid, laps 1 and 2 and the start of lap 3. */
const FRAME_COUNT = 1_600;

function readMemoryImages(): Buffer[] {
  const images: Buffer[] = [];
  for (const frame of readAMS2DumpFramesFromBuffer(gunzipSync(readFileSync(CAPTURE)))) {
    images.push(frame.subarray(AMS2_FRAME_HEADER_SIZE));
    if (images.length === FRAME_COUNT) break;
  }
  return images;
}

/** Shows the next recorded memory image on every read, then keeps the last one. */
export class ReplayedAms2MemoryReader {
  private readonly images = readMemoryImages();
  private readonly end = Promise.withResolvers<void>();
  private latest = -1;
  readonly exhausted = this.end.promise;

  start(): void {}
  async stop(): Promise<void> {}

  readLatest(): Buffer {
    const last = this.images.length - 1;
    if (this.latest < last && ++this.latest === last) this.end.resolve();
    return this.images[this.latest]!;
  }
}
