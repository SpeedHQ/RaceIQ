import { expect, test } from "bun:test";
import { resolveAcEvoMotecCarTrack } from "../../src/motec";

const log = { vehicleId: " Logged Car ", venue: " Logged Venue " } as Parameters<typeof resolveAcEvoMotecCarTrack>[0];

test("a typed car name wins over the picked car ID, which wins over the log", () => {
  expect(resolveAcEvoMotecCarTrack(log)).toMatchObject({ carModel: "Logged Car", trackName: "Logged Venue" });
  expect(resolveAcEvoMotecCarTrack(log, { carName: "  ", carId: " Picked Car " })).toMatchObject({ carModel: "Picked Car", carId: " Picked Car " });
  expect(resolveAcEvoMotecCarTrack(log, { carName: " Typed Car ", carId: "Picked Car", trackName: " Typed Venue " }))
    .toMatchObject({ carModel: "Typed Car", carId: "Picked Car", trackName: "Typed Venue" });
});
