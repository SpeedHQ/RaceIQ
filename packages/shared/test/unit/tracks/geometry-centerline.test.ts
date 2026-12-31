import { expect, test } from "bun:test";
import { loadTrackGeometryCenterline, trackGeometrySource } from "@raceiq/shared/racing/tracks/storage/meta";

test("a layout borrowed from Forza has a centerline", () => {
  expect(trackGeometrySource("sebring", "lmu")).toBe("fm-2023");
  expect(loadTrackGeometryCenterline("sebring", "lmu")!.length).toBeGreaterThan(20);
  expect(loadTrackGeometryCenterline("no-such-track", "lmu")).toBeNull();
});

test("a layout does not take the file of a longer slug", () => {
  expect(loadTrackGeometryCenterline("le-mans", "fm-2023")).not.toEqual(loadTrackGeometryCenterline("le-mans-old", "fm-2023"));
});
