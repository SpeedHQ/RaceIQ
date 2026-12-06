import { readFile } from "node:fs/promises";
import { getExperiment } from "@raceiq/backend-core/db/experiment-queries";
import { getExperimentVersion } from "@raceiq/backend-core/db/experiment-version-queries";
import { getTuneById } from "@raceiq/backend-core/db/tune-queries";
import { log } from "@raceiq/backend-core/runtime/logger";
import { carSetupBumpstopRanges } from "@raceiq/game-ac-evo/carsetup";
import { parseCarSetup } from "@raceiq/game-ac-evo/carsetup-wire";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { SuspensionStops } from "../contracts/replay";
import { sceneRequest } from "./scene-host";

type LapSetupLinks = Partial<Pick<LapMeta, "gameId" | "carId" | "tuneId" | "experimentId" | "experimentVersionId">>;

type Bumpstops = SuspensionStops["bumpstopM"];

// Bumpstops are an optional replay enrichment. A source that is absent (not linked, another
// game's tune, missing file, no installed car) yields null so the next source applies. An
// unexpected failure (database error, corrupt tune settings, undecodable file, worker fault)
// is logged and also treated as absent, so one bad source cannot fail the replay request.
function sourceFailed(source: string, error: unknown): null {
  log.warn({ err: error, source }, "AC EVO bumpstop source failed; skipping");
  return null;
}

async function tuneBumpstops(tuneId: number): Promise<Bumpstops | null> {
  const tune = await getTuneById(tuneId);
  if (tune?.gameId !== "ac-evo") return null;
  const settings: unknown = JSON.parse(tune.settings);
  const encoded = settings && typeof settings === "object" && "carSetupBase64" in settings ? settings.carSetupBase64 : undefined;
  const setup = typeof encoded === "string" ? parseCarSetup(Buffer.from(encoded, "base64")) : null;
  return setup && carSetupBumpstopRanges(setup);
}

async function fileBumpstops(path: string | null | undefined): Promise<Bumpstops | null> {
  if (!path) return null;
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const setup = parseCarSetup(bytes);
  return setup && carSetupBumpstopRanges(setup);
}

function isBumpstops(value: unknown): value is Bumpstops {
  return Array.isArray(value) && value.length === 4 && value.every(item => typeof item === "number" && Number.isFinite(item));
}

// The installed game's defaults do not change while the server runs; only found cars are cached.
const carDefaults = new Map<string, Bumpstops>();

/** The installed game's default for the car; the scene worker owns the game archive. */
async function installedCarBumpstops(carId: string): Promise<Bumpstops | null> {
  const cached = carDefaults.get(carId);
  if (cached) return cached;
  const response = await sceneRequest(`/api/replay/evo-scene/car-bumpstops?carId=${encodeURIComponent(carId)}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Scene worker answered ${response.status}`);
  const body: unknown = await response.json();
  const bumpstopM = body && typeof body === "object" && "bumpstopM" in body ? body.bumpstopM : undefined;
  if (!isBumpstops(bumpstopM)) throw new Error("Scene worker returned malformed bumpstops");
  carDefaults.set(carId, bumpstopM);
  return bumpstopM;
}

async function experimentBumpstops(experimentId: number | null | undefined, versionId: number | null | undefined): Promise<Bumpstops | null> {
  if (versionId != null) return fileBumpstops((await getExperimentVersion(versionId))?.setupPath);
  if (experimentId != null) return fileBumpstops((await getExperiment(experimentId))?.baseSetupPath);
  return null;
}

/**
 * AC EVO bumpstop positions for replay, most specific first: the setup linked to the lap,
 * the setup its experiment version tested, the experiment's base setup (laps added without
 * a version), then the setup the installed game loads by default for the car.
 */
export async function resolveSuspensionStops(lap: LapSetupLinks): Promise<SuspensionStops | null> {
  if (lap.gameId !== "ac-evo") return null;
  const { tuneId, experimentId, experimentVersionId, carId } = lap;
  if (tuneId != null) {
    const fromTune = await tuneBumpstops(tuneId).catch(error => sourceFailed("lap-setup", error));
    if (fromTune) return { bumpstopM: fromTune, source: "lap-setup" };
  }
  const fromExperiment = await experimentBumpstops(experimentId, experimentVersionId).catch(error => sourceFailed("experiment-setup", error));
  if (fromExperiment) return { bumpstopM: fromExperiment, source: "experiment-setup" };
  if (!carId) return null;
  const fromCar = await installedCarBumpstops(carId).catch(error => sourceFailed("car-default", error));
  return fromCar ? { bumpstopM: fromCar, source: "car-default" } : null;
}
