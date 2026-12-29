import { rememberIRacingIdentity } from "@raceiq/game-iracing-metadata/index";
import type { DiscoveredIdentityPort } from "@raceiq/game-sdk/games/host-ports";
import type { IRacingSessionSnapshot } from "@raceiq/capture-formats/iracing/source-frame";

/**
 * Persist identity accepted at an explicit source boundary. The registry keeps
 * the first name observed for each native ordinal, so a later recording cannot
 * silently rename an existing car or track.
 */
async function registerAcceptedIRacingIdentity(
  identities: DiscoveredIdentityPort,
  identity: Pick<
    IRacingSessionSnapshot,
    "carId" | "carName" | "trackId" | "trackName"
  >,
): Promise<void> {
  const writes: Promise<void>[] = [];
  if (identity.carId >= 0 && identity.carName) {
    writes.push(
      identities.registerCar("iracing", String(identity.carId), identity.carName),
    );
  }
  if (identity.trackId >= 0 && identity.trackName) {
    writes.push(
      identities.registerTrack(
        "iracing",
        String(identity.trackId),
        identity.trackName,
      ),
    );
  }
  await Promise.all(writes);

  const [carName, trackName] = await Promise.all([
    identity.carId >= 0
      ? identities.getCarName("iracing", String(identity.carId))
      : undefined,
    identity.trackId >= 0
      ? identities.getTrackName("iracing", String(identity.trackId))
      : undefined,
  ]);
  rememberIRacingIdentity({
    carId: identity.carId,
    carName: carName ?? identity.carName,
    trackId: identity.trackId,
    trackName: trackName ?? identity.trackName,
  });
}

/**
 * Accept identity from the live SDK source. Parsers and passive replay remain
 * pure so merely reading a historical capture cannot mutate the registry.
 */
export async function registerLiveIRacingIdentity(
  identities: DiscoveredIdentityPort,
  session: Pick<IRacingSessionSnapshot, "carId" | "carName" | "trackId" | "trackName">,
): Promise<void> {
  await registerAcceptedIRacingIdentity(identities, session);
}

/**
 * Accept identity when the user explicitly commits a validated IBT import.
 * Preview and cancel remain read-only.
 */
export async function registerImportedIRacingIdentity(
  identities: DiscoveredIdentityPort,
  identity: Pick<
    IRacingSessionSnapshot,
    "carId" | "carName" | "trackId" | "trackName"
  >,
): Promise<void> {
  await registerAcceptedIRacingIdentity(identities, identity);
}
