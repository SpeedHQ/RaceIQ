import { expect, test } from "bun:test";
import { forzaServerAdapter } from "../../src/index";

test("FM-2023 remains without a parser checkpoint codec", () => {
  expect("captureParserCheckpoint" in forzaServerAdapter).toBe(false);
  expect("restoreParserCheckpoint" in forzaServerAdapter).toBe(false);
});
