import { expect, test } from "bun:test";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { canReadLapMetadata } from "../../src/hooks/laps";

const lap = (id: number, state: string) => ({ id, processing: { state } }) as LapMeta;

test("telemetry is read only when every chosen lap is ready", () => {
  const laps = [lap(1, "ready"), lap(2, "ready"), lap(3, "queued"), lap(4, "processing"), lap(5, "failed")];
  expect(canReadLapMetadata(laps, false, [1, 2])).toBe(true);
  for (const id of [3, 4, 5]) expect(canReadLapMetadata(laps, false, [1, id])).toBe(false);
});

test("telemetry waits for the lap list and is not read after it fails", () => {
  expect(canReadLapMetadata(undefined, false, [1])).toBe(false);
  expect(canReadLapMetadata([lap(1, "ready")], true, [1])).toBe(false);
});
