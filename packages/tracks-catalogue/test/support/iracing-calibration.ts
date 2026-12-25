import type { IRacingTrackCalibration } from "@raceiq/shared/racing/tracks/geometry/iracing-reference";

export const geometryHash = "a".repeat(64);
export const calibration: IRacingTrackCalibration = {
  source: "recorded-reference", referenceLapId: 29, geometryHash,
  origin: { latitude: 44, longitude: -1, altitude: 12 },
  alignment: { scale: 1, cos: 1, sin: 0, tx: 0, tz: 0, flipX: false, flipZ: false },
  elevationsM: [0, 1, 2], meanErrorM: 4,
};
