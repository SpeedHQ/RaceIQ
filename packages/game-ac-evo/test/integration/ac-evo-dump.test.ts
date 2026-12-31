import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GRAPHICS as ACC_GRAPHICS, PHYSICS as ACC_PHYSICS, STATIC as ACC_STATIC } from "@raceiq/capture-formats/acc/structs";
import { GRAPHICS_EVO, PHYSICS, STATIC_EVO } from "@raceiq/capture-formats/ac-evo/structs";
import { readKunosFrames } from "@raceiq/capture-formats/kunos/dump";
import { KunosRecorder } from "@raceiq/game-kunos/recorder";
import { acEvoRecorder } from "../../src/recorder";

const evoPages = {
  physics: Buffer.alloc(PHYSICS.SIZE, 1),
  graphics: Buffer.alloc(GRAPHICS_EVO.MAPPED_SIZE, 2),
  staticData: Buffer.alloc(STATIC_EVO.SIZE, 3),
};
const accPages = {
  physics: Buffer.alloc(ACC_PHYSICS.SIZE, 1),
  graphics: Buffer.alloc(ACC_GRAPHICS.SIZE, 2),
  staticData: Buffer.alloc(ACC_STATIC.SIZE, 3),
};

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "ac-evo-dump-"));
  spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  spyOn(console, "warn").mockRestore();
  rmSync(directory, { recursive: true, force: true });
});

async function recordDump(recorder: KunosRecorder, pages: typeof evoPages): Promise<string> {
  const path = recorder.start(directory);
  recorder.writePhysics(pages.physics);
  recorder.writeGraphics(pages.graphics);
  recorder.writeStatic(pages.staticData);
  await recorder.stop();
  return path;
}

function withHeader(path: string, magic: string, version: number): string {
  const bytes = readFileSync(path);
  bytes.write(magic, 0, "latin1");
  bytes.writeUInt32LE(version, 8);
  const rewritten = join(directory, `rewritten-${version}.bin`);
  writeFileSync(rewritten, bytes);
  return rewritten;
}

describe("AC Evo dump format", () => {
  test("the AC Evo recorder writes its own header, which only the AC Evo reader accepts", async () => {
    const path = await recordDump(acEvoRecorder, evoPages);

    const header = readFileSync(path).subarray(0, 16);
    expect(header.toString("latin1", 0, 8)).toBe("ACEVTST\0");
    expect(header.readUInt32LE(8)).toBe(1);
    expect(header.readUInt32LE(12)).toBe(3);
    expect(readKunosFrames("ac-evo", path)).toEqual([evoPages]);
    expect(readKunosFrames("acc", path)).toEqual([]);
  });

  test.each([2, 3])("an older AC Evo dump with ACC's v%i header opens as AC Evo and not as ACC", async (version) => {
    const pages = { ...evoPages, graphics: Buffer.alloc(GRAPHICS_EVO.SIZE, 2) };
    const path = withHeader(await recordDump(acEvoRecorder, pages), "ACCTEST\0", version);

    expect(readKunosFrames("ac-evo", path)).toEqual([pages]);
    expect(readKunosFrames("acc", path)).toEqual([]);
  });

  test("an ACC dump does not open as AC Evo", async () => {
    const path = await recordDump(new KunosRecorder("acc"), accPages);

    expect(readKunosFrames("acc", path)).toEqual([accPages]);
    expect(readKunosFrames("ac-evo", path)).toEqual([]);
  });

  test("AC Evo versions are checked against AC Evo's own list", async () => {
    const path = await recordDump(acEvoRecorder, evoPages);

    expect(readKunosFrames("ac-evo", withHeader(path, "ACEVTST\0", 3))).toEqual([]);
  });
});
