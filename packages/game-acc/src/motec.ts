import { getAccCarByModel, getAccCarName } from "@raceiq/game-acc-metadata/racing/cars/acc";
import { getAccTrackByName, getAccTrackBySetupFolder } from "@raceiq/game-acc-metadata/racing/tracks/catalogs/acc";
import {
  convertKunosMotecToPackets,
  type KunosMotecPacketProfile,
} from "@raceiq/game-kunos/motec-packets";
import type { LdLog } from "@raceiq/game-sdk/motec/ld";
import type { MotecCarTrack, MotecCarTrackOverride, MotecConversionResult } from "@raceiq/game-sdk/motec/types";

export function resolveAccMotecCarTrack(log: LdLog, override?: MotecCarTrackOverride): MotecCarTrack {
  const car = getAccCarByModel(log.vehicleId);
  const track = getAccTrackBySetupFolder(log.venue) ?? getAccTrackByName(log.venue);
  const carId = override?.carId ?? String(car?.id ?? "");
  const trackId = override?.trackId ?? String(track?.id ?? "");
  return {
    carId,
    trackId,
    carModel: override?.carName ?? (carId ? getAccCarName(Number(carId)) : log.vehicleId),
    trackName: override?.trackName ?? track?.name ?? log.venue,
  };
}
const ACC_MOTEC_PACKET_PROFILE = {
  gameId: "acc",
  drivetrainType: 0,
  currentRaceTime: "session",
  tireCompound: "",
  detailedTireTemperatures: false,
  brakePadWear: 0,
  currentSectorIndex: 0,
  trackGripStatus: "",
  includeUnknownCarModel: false,
} satisfies KunosMotecPacketProfile;
export function convertAccMotecToPackets(log: LdLog, beacons: number[], carTrack: MotecCarTrack): MotecConversionResult {
  return convertKunosMotecToPackets(log, beacons, carTrack, ACC_MOTEC_PACKET_PROFILE);
}
