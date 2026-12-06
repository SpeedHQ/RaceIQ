import { getExperiment } from "@raceiq/backend-core/db/experiment-queries";
import { getExperimentVersion } from "@raceiq/backend-core/db/experiment-version-queries";
import { getTuneById } from "@raceiq/backend-core/db/tune-queries";
import { carSetupBumpstopRanges, readCarSetupFile } from "@raceiq/game-ac-evo/carsetup";
import { parseCarSetup } from "@raceiq/game-ac-evo/carsetup-wire";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { SuspensionStops } from "../contracts/replay";
import { sceneRequest } from "./scene-host";

type LapSetupLinks = Partial<Pick<LapMeta, "gameId" | "carId" | "tuneId" | "experimentId" | "experimentVersionId">>;

type Bumpstops = SuspensionStops["bumpstopM"];

async function tuneBumpstops(tuneId: number): Promise<Bumpstops | null> {
  const tune = await getTuneById(tuneId);
  if (tune?.gameId !== "ac-evo") return null;
  const settings: unknown = JSON.parse(tune.settings);
  const encoded = settings && typeof settings === "object" && "carSetupBase64" in settings ? settings.carSetupBase64 : undefined;
  const setup = typeof encoded === "string" ? parseCarSetup(Buffer.from(encoded, "base64")) : null;
  return setup && carSetupBumpstopRanges(setup);
}

async function fileBumpstops(path: string | null | undefined): Promise<Bumpstops | null> {
  const setup = path ? await readCarSetupFile(path) : null;
  return setup && carSetupBumpstopRanges(setup);
}

/** The installed game's default for the car; the scene worker owns the game archive. */
async function installedCarBumpstops(carId: string): Promise<Bumpstops | null> {
  const response = await sceneRequest(`/api/replay/evo-scene/car-bumpstops?carId=${encodeURIComponent(carId)}`);
  if (!response.ok) return null;
  const { bumpstopM } = await response.json() as { bumpstopM: Bumpstops };
  return bumpstopM;
}

/** A source that is missing, unreadable or not an EVO setup yields nothing, so the next one applies. */
async function attempt(load: () => Promise<Bumpstops | null | undefined> | Bumpstops | undefined): Promise<Bumpstops | null> {
  try { return await load() ?? null; } catch { return null; }
}

/**
 * AC EVO bumpstop positions for replay, most specific first: the setup linked to the lap,
 * the setup its experiment version tested, the experiment's base setup (laps added without
 * a version), then the setup the installed game loads by default for the car.
 */
export async function resolveSuspensionStops(lap: LapSetupLinks): Promise<SuspensionStops | null> {
  if (lap.gameId !== "ac-evo") return null;
  const { tuneId, experimentId, experimentVersionId } = lap;
  const fromTune = tuneId != null ? await attempt(() => tuneBumpstops(tuneId)) : null;
  if (fromTune) return { bumpstopM: fromTune, source: "lap-setup" };
  const fromExperiment = experimentVersionId != null
    ? await attempt(async () => fileBumpstops((await getExperimentVersion(experimentVersionId))?.setupPath))
    : experimentId != null ? await attempt(async () => fileBumpstops((await getExperiment(experimentId))?.baseSetupPath)) : null;
  if (fromExperiment) return { bumpstopM: fromExperiment, source: "experiment-setup" };
  const { carId } = lap;
  const fromCar = carId ? await attempt(() => installedCarBumpstops(carId)) : null;
  return fromCar ? { bumpstopM: fromCar, source: "car-default" } : null;
}
