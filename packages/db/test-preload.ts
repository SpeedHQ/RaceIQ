import { afterAll } from "bun:test";
import "./test-data-dir";
import { closeDb } from "./index";
import { initDb } from "./init";

if (process.env.RACEIQ_UNIT_TESTS !== "1") {
  await initDb();
  afterAll(() => closeDb());
}
