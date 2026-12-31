import type { GameId } from "@raceiq/shared/games/ids";
import { GamePackDescriptorSchema, gamePackArchiveName, GamePackInfoSchema, gamePackTag, GAMES_WITH_PACKS } from "@raceiq/shared/platform/runtime/asset-packs";
import descriptorJson from "@raceiq/shared/data/game-packs.json" with { type: "json" };

// An app whose required pack release is missing or incomplete could never finish its setup.
const { packageVersion } = GamePackDescriptorSchema.parse(descriptorJson);
const tag = gamePackTag(packageVersion);
const base = process.env.RACEIQ_ASSET_PACK_BASE_URL ?? "https://github.com/SpeedHQ/raceiq-game-packs/releases";

function descriptionProblem(gameId: GameId, archive: string, description: unknown, size: number): string | null {
  const parsed = GamePackInfoSchema.safeParse(description);
  if (!parsed.success) return `${gameId}: invalid description of ${archive}`;
  if (parsed.data.gameId !== gameId || parsed.data.packageVersion !== packageVersion) return `${gameId}: the description is for ${parsed.data.gameId} ${parsed.data.packageVersion}`;
  return size === parsed.data.bytes ? null : `${gameId}: ${archive} has ${size} bytes instead of ${parsed.data.bytes}`;
}

async function packProblem(gameId: GameId): Promise<string | null> {
  const archive = gamePackArchiveName(gameId, packageVersion);
  const url = `${base}/download/${tag}/${archive}`;
  const [info, zip] = await Promise.all([
    fetch(url.replace(/\.zip$/, ".json"), { signal: AbortSignal.timeout(30_000) }),
    fetch(url, { method: "HEAD", signal: AbortSignal.timeout(30_000) }),
  ]);
  if (!info.ok) return `${gameId}: ${archive.replace(/\.zip$/, ".json")} answered ${info.status}`;
  if (!zip.ok) return `${gameId}: ${archive} answered ${zip.status}`;
  return descriptionProblem(gameId, archive, await info.json(), Number(zip.headers.get("content-length")));
}

const found = (await Promise.all(GAMES_WITH_PACKS.map(packProblem))).filter((problem) => problem !== null);
if (found.length > 0) {
  console.error(`Release ${tag} of raceiq-game-packs is not complete:\n${found.join("\n")}\nPublish it before releasing RaceIQ.`);
  process.exit(1);
}
console.log(`Release ${tag} of raceiq-game-packs has every game.`);
