import { readFileSync, realpathSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";

import { publishExperimentRunEvent } from "@raceiq/backend-core/experiments/run-events";
import { getExperiment } from "@raceiq/db/experiment-queries";
import { listExperimentVersions } from "@raceiq/db/experiment-version-queries";
import { acEvoCarImageModel } from "@raceiq/game-ac-evo-metadata/car-images";
import { getAcEvoCarByFolder } from "@raceiq/game-ac-evo-metadata/racing/cars/ac-evo";
import { carSlugFromPresetId } from "@raceiq/game-ac-evo/carsetup";
import { parseCarSetup } from "@raceiq/game-ac-evo/carsetup-wire";
import { matchAcEvoSetupFolder } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { getAllAccCars } from "@raceiq/game-acc-metadata/racing/cars/acc";
import { getAccTracks } from "@raceiq/game-acc-metadata/racing/tracks/catalogs/acc";
import { IdParamSchema } from "@raceiq/shared/platform/http/route-schemas";
import { AccSetupJsonSchema, setupFileFormat, type SetupGameId } from "@raceiq/shared/racing/setups/file-formats";
import type { SetupsServerServices } from "../services";
import { findAcEvoCar, listSetupFiles, sha256 } from "../tunes/setup-folder";

/** Two polls closer than this can both land inside one game write. */
const SETUP_SCAN_GAP_MS = 500;

type Experiment = NonNullable<Awaited<ReturnType<typeof getExperiment>>>;
type Version = Awaited<ReturnType<typeof listExperimentVersions>>[number];
type ListedSetup = ReturnType<typeof listSetupFiles>[number];
type Observation = { size: number; hash: string; seenAt: number; announced: boolean };

interface SetupCandidate {
  path: string;
  fileName: string;
  trackFolder: string;
  modifiedAt: string;
  match: "exact" | "shared-folder" | "other-track";
  change: "new" | "modified";
  versionId: number | null;
}

const observations = new Map<number, Map<string, Observation>>();

function accCarFolders(identity: string): string[] {
  const car = getAllAccCars().find((candidate) => String(candidate.id) === identity || candidate.name === identity || candidate.model === identity);
  return car ? [car.model] : [];
}

function acEvoCarFolders(identity: string): string[] {
  const car = findAcEvoCar(identity);
  if (!car) return [];
  const names = [car.name.trim(), car.model];
  if (!car.model) return names;
  const installed = acEvoCarImageModel(car.model);
  return [...names, installed, getAcEvoCarByFolder(installed)?.name.trim() ?? installed];
}

function carFolders(experiment: Experiment): Set<string> {
  const knownFolders = experiment.gameId === "acc" ? accCarFolders : acEvoCarFolders;
  const folders = new Set<string>();
  for (const identity of [experiment.carId, experiment.carName]) {
    if (!identity) continue;
    folders.add(identity.trim());
    for (const folder of knownFolders(identity)) folders.add(folder);
  }
  return folders;
}

function matchTrack(experiment: Experiment, folder: string): SetupCandidate["match"] {
  if (!experiment.trackId) return "other-track";
  if (experiment.gameId === "ac-evo") return matchAcEvoSetupFolder(folder, experiment.trackId);
  const track = getAccTracks().get(Number(experiment.trackId));
  if (!track || track.setupFolder !== folder) return "other-track";
  return [...getAccTracks().values()].filter((other) => other.setupFolder === folder).length > 1 ? "shared-folder" : "exact";
}

function isAccSetup(bytes: Buffer): boolean {
  try { return AccSetupJsonSchema.safeParse(JSON.parse(bytes.toString("utf-8"))).success; }
  catch { return false; }
}

function isAcEvoSetupFor(bytes: Buffer, folders: Set<string>): boolean {
  try {
    const decoded = parseCarSetup(bytes);
    if (!decoded || decoded.raw.length === 0) return false;
    const slug = carSlugFromPresetId(decoded.presetId);
    return !slug || !getAcEvoCarByFolder(slug) || folders.has(slug);
  } catch {
    return false;
  }
}

function isOfferable(experiment: Experiment, fileName: string, bytes: Buffer, folders: Set<string>): boolean {
  if (!fileName.toLowerCase().endsWith(setupFileFormat(experiment.gameId as SetupGameId).extension)) return false;
  return experiment.gameId === "acc" ? isAccSetup(bytes) : isAcEvoSetupFor(bytes, folders);
}

function readSetupFile(realBase: string, absolutePath: string): { path: string; bytes: Buffer; changedAt: number } | null {
  try {
    const path = realpathSync(absolutePath);
    if (!path.startsWith(realBase + sep)) return null;
    const stat = statSync(path);
    const changedAt = Math.max(stat.mtimeMs, stat.birthtimeMs);
    return { path, bytes: readFileSync(path), changedAt };
  } catch {
    return null;
  }
}

function isUnrecorded(versions: Version[], owners: Version[], hash: string, changedAt: number, createdAt: number): boolean {
  const owner = owners.at(-1);
  if (!owner) return changedAt >= createdAt && !versions.some((version) => version.setupSha256 === hash);
  if (owners.some((version) => version.setupSha256 === hash)) return false;
  return !!owner.setupSha256 || changedAt >= createdAt;
}

interface Scan {
  experiment: Experiment;
  versions: Version[];
  folders: Set<string>;
  createdAt: number;
  realBase: string;
  previous: Map<string, Observation>;
  current: Map<string, Observation>;
  found: string[];
  now: number;
}

function readCarFile(scan: Scan, file: ListedSetup) {
  if (!scan.folders.has(file.carModel)) return null;
  const read = readSetupFile(scan.realBase, file.absolutePath);
  return read && read.bytes.length > 0 ? read : null;
}

/** Records this poll's sighting and returns it only when an earlier poll saw the same content. */
function settledObservation(scan: Scan, path: string, size: number, hash: string): Observation | null {
  const seen = scan.previous.get(path);
  const same = seen?.size === size && seen.hash === hash;
  const observation = same ? seen : { size, hash, seenAt: scan.now, announced: false };
  scan.current.set(path, observation);
  return same && scan.now - observation.seenAt >= SETUP_SCAN_GAP_MS ? observation : null;
}

function toCandidate(experiment: Experiment, file: ListedSetup, path: string, owner: Version | undefined): SetupCandidate {
  return {
    path, fileName: file.fileName, trackFolder: file.trackName, modifiedAt: file.modifiedAt,
    match: matchTrack(experiment, file.trackName),
    change: owner ? "modified" : "new",
    versionId: owner?.id ?? null,
  };
}

/** Offers a file only once two polls have seen it unchanged. */
function scanFile(scan: Scan, file: ListedSetup): SetupCandidate | null {
  const read = readCarFile(scan, file);
  if (!read) return null;
  const { path, bytes, changedAt } = read;
  const hash = sha256(bytes);
  const owners = scan.versions.filter((version) => version.setupPath === path);
  if (!isUnrecorded(scan.versions, owners, hash, changedAt, scan.createdAt)) return null;
  const observation = settledObservation(scan, path, bytes.length, hash);
  if (!observation || !isOfferable(scan.experiment, file.fileName, bytes, scan.folders)) return null;
  if (!observation.announced) {
    observation.announced = true;
    scan.found.push(file.fileName);
  }
  return toCandidate(scan.experiment, file, path, owners.at(-1));
}

export const createSetupCandidateRoutes = ({ getSetupsBaseDir }: Pick<SetupsServerServices, "getSetupsBaseDir">) => new Hono()
  .get("/api/experiments/:id/setup-candidates",
    zValidator("param", IdParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const experiment = await getExperiment(id);
      if (!experiment) return c.json({ error: "Tuning session not found", code: "experiment-not-found" }, 404);
      const candidates: SetupCandidate[] = [];
      const gameId = experiment.gameId;
      if (gameId !== "acc" && gameId !== "ac-evo") return c.json({ candidates });
      const baseDir = await getSetupsBaseDir(gameId);
      if (!baseDir) return c.json({ candidates });

      const scan: Scan = {
        experiment,
        versions: await listExperimentVersions(id),
        folders: carFolders(experiment),
        createdAt: Date.parse(`${experiment.createdAt.replace(" ", "T")}Z`),
        realBase: realpathSync(resolve(baseDir)),
        previous: observations.get(id) ?? new Map<string, Observation>(),
        current: new Map<string, Observation>(),
        found: [],
        now: Date.now(),
      };

      for (const file of listSetupFiles(gameId, scan.realBase)) {
        const candidate = scanFile(scan, file);
        if (candidate) candidates.push(candidate);
      }
      observations.set(id, scan.current);
      for (const fileName of scan.found) publishExperimentRunEvent({ kind: "setup-found", experimentId: id, gameId, fileName });
      candidates.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
      return c.json({ candidates });
    });
