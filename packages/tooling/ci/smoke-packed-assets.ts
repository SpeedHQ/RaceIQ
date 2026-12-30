import { KNOWN_GAME_IDS } from "@raceiq/shared/games/ids";
import { findGameFiles } from "@raceiq/tooling-build/build/asset-packs";

/** A packed build must contain no game files, start and list tracks before any pack is installed, and answer 404 for images it does not have. */
export async function verifyPackedAssets(origin: string, distDir: string): Promise<void> {
  const shipped = findGameFiles(distDir);
  if (shipped.length > 0) throw new Error(`The installer contains ${shipped.length} files that belong in a game pack, such as ${shipped[0]}`);
  const setup = await fetch(`${origin}/api/auth/setup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: null, exposureConfirmed: true }),
  });
  // 409: an earlier smoke of the same data directory already chose access.
  if (!setup.ok && setup.status !== 409) throw new Error(`Access setup failed: ${setup.status}`);
  for (const gameId of KNOWN_GAME_IDS) {
    // Gran Turismo 7 has no track list.
    if (gameId === "gt7") continue;
    const tracks = await fetch(`${origin}/api/tracks?gameId=${gameId}`);
    if (tracks.status !== 200) throw new Error(`Tracks for ${gameId} failed without its asset pack: ${tracks.status}`);
  }
  const image = await fetch(`${origin}/game-images/acc/cars/acc-1.webp`);
  if (image.status !== 404) throw new Error(`A car image that belongs in an asset pack answered ${image.status}`);
}
