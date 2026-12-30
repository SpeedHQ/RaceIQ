import { Hono } from "hono";
import { acEvoCarImageModel } from "@raceiq/game-ac-evo-metadata/car-images";
import { getAcEvoCarByDisplayName } from "@raceiq/game-ac-evo-metadata/racing/cars/ac-evo";
import { getAcEvoFreeRoamRoutes, getAllAcEvoFreeRoamRoutes } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";
import type { TimeAttackRoute } from "@raceiq/game-ac-evo-metadata/racing/free-roam/types";
import { AC_EVO_FREE_ROAM_MAPS } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { groundResponse } from "./evo-scene/ground-tile";
import { decodeSceneOnPool } from "./scene-engine/scene-job-tokens";
import { roadChartIndex, roadChartTilePng, type RoadChartIndex } from "./evo-scene/road-chart";
import { groundDirectory, type GroundField } from "./evo-scene/ground";
import { evoCarBumpstops, installedEvoCarModel } from "./evo-scene/car-glb";
import { createEvoCarModels } from "./evo-scene/car-models";
import { indexFreeRoamRoutes } from "./evo-scene/free-roam";
import { resolveTrackScene } from "./evo-scene/layouts";
import { authoredVenueLines, generatedIdealLine, type EvoVenueLines } from "./evo-scene/venue-lines";
import type { WorldRect } from "./evo-scene/satellite";
import { indexVenue, type IndexedVenue } from "./evo-scene/world";
import {
  archiveIdentity, evoArchiveOverride, findEvoSceneArchive, openEvoSceneArchive,
  type EvoSceneArchive,
} from "./evo-scene-install";
import { createEvoSceneResources } from "./evo-scene-resources";
import { workerDecoder } from "./evo-scene-worker-decoder";
import { gameInstallRevision } from "./game-install-settings";
import { sceneError, sceneHeaders } from "./scene-engine/packet";
import { createSceneVenues, type SceneInstall, type SceneVenue } from "./scene-engine/venues";

const scenePrefix = "/api/replay/evo-scene";
/** Landscape textures stretch over kilometres, which only an overhead picture shows at once. */
const OVERHEAD_COLOR_PX = 2048;

interface EvoInstall extends SceneInstall {
  path: string;
  archive: EvoSceneArchive;
  carModel: ReturnType<typeof createEvoCarModels>;
}

const venues = createSceneVenues<EvoInstall>({
  name: "EVO",
  prefix: scenePrefix,
  maxScenes: 4,
  open() {
    const archiveOverride = evoArchiveOverride();
    const path = findEvoSceneArchive(archiveOverride);
    const identity = path && archiveIdentity(path);
    if (!path || !identity) return;
    const installRevision = gameInstallRevision("ac-evo");
    const archive = openEvoSceneArchive(path);
    return {
      path, archive,
      carModel: createEvoCarModels(async (model, full) => (await decodeSceneOnPool("evo-car", { archive: path, model, full })).glb),
      current: () => installRevision === gameInstallRevision("ac-evo")
        && archiveOverride === evoArchiveOverride() && archiveIdentity(path) === identity,
      close: () => archive.close(),
    };
  },
});

const noInstalledCar = () => sceneError(404, "No installed EVO car for this recording");
const installationChanged = () => sceneError(503, "EVO installation changed");

/** The installed car's model for a single `carId` query value, or the error response to return. */
function requestedCarModel(archive: EvoSceneArchive, ids: string[] | undefined): string | Response {
  const id = ids?.[0];
  if (ids?.length !== 1 || !id?.trim() || id.length > 512) return sceneError(400, "Expected one EVO car ID");
  const listed = getAcEvoCarByDisplayName(id)?.model;
  const model = installedEvoCarModel(archive, id) ?? (listed && acEvoCarImageModel(listed));
  return model && /^[a-z0-9_]+$/.test(model) ? model : noInstalledCar();
}

/**
 * An indexed venue as the engine serves it. Assets decode on the worker pool; aerial-photo ground under a
 * free-roam route is an extra `ground` resource kind. `routes` are the free-roam routes the scenery follows:
 * driving path and gates, in world x/z.
 */
function evoVenue(
  { path }: EvoInstall,
  indexed: IndexedVenue & { ground?: GroundField },
  lines?: EvoVenueLines,
  routes?: Pick<TimeAttackRoute, "gates" | "path">[],
  colorSize?: number,
): SceneVenue {
  const resources = createEvoSceneResources(indexed, workerDecoder(path, colorSize));
  const { ground } = indexed;
  return {
    resources: ground ? {
      directory: resources.directory,
      resource: (kind, id) => kind === "ground" ? groundResponse(ground, id, async (x, z) => (await decodeSceneOnPool("evo-ground-tile", { archive: path, map: ground.map, x, z })).png) : resources.resource(kind, id),
    } : resources,
    manifest: { lines, ground: ground && groundDirectory(ground), routes },
  };
}

function serveFreeRoam(map: string, kind: string, routes: readonly TimeAttackRoute[]): Promise<Response> {
  return venues.serve(install => ({
    key: `free-roam:${map}:${kind}:${routes.map(route => route.id).sort().join("+")}`,
    buildError: "Cannot index EVO free-roam route",
    build: () => evoVenue(install, indexFreeRoamRoutes(install.archive, map, routes), undefined, routes.map(({ gates, path }) => ({ gates, path }))),
  }));
}

const roadCharts = new WeakMap<EvoSceneArchive, Map<string, RoadChartIndex>>();

/** Whole numbers within the world's extent; rejects NaN, Infinity and empty values. */
function worldNumber(value: string | undefined): number | undefined {
  const number = value ? Number(value) : NaN;
  return Number.isFinite(number) && Math.abs(number) < 1e6 ? number : undefined;
}

/** The rectangle of `minX, minZ, maxX, maxZ`, or null when any of them is missing or not a world number. */
function worldRect(values: (string | undefined)[]): WorldRect | null {
  const [minX, minZ, maxX, maxZ, ...rest] = values.map(worldNumber);
  if (minX === undefined || minZ === undefined || maxX === undefined || maxZ === undefined || rest.length) return null;
  return { minX, minZ, maxX, maxZ };
}

export const evoSceneRoutes = new Hono()
  // The aerial photo of a free-roam map over a world rectangle, for the 2D road map's ground layer.
  .get(`${scenePrefix}/satellite`, async c => {
    const map = AC_EVO_FREE_ROAM_MAPS.find(candidate => candidate.key === c.req.query("map"));
    const rect = worldRect(["minX", "minZ", "maxX", "maxZ"].map(name => c.req.query(name)));
    if (!map || !rect) {
      return sceneError(400, "Expected a free-roam map and world rectangle");
    }
    const install = venues.requireInstall();
    if (install instanceof Response) return install;
    try {
      const { png } = await decodeSceneOnPool("evo-satellite", { archive: install.path, map: map.key, rect });
      return png
        ? new Response(png, { headers: { ...sceneHeaders, "Cache-Control": "private, max-age=3600", "Content-Type": "image/png" } })
        : sceneError(404, "EVO satellite image not found");
    } catch {
      return sceneError(422, "Cannot decode EVO satellite image");
    }
  })
  // The game's own road chart: without `level`, the tiles that ship; with `level`, `x` and `z`, one transparent PNG tile.
  .get(`${scenePrefix}/road-chart`, c => {
    const map = AC_EVO_FREE_ROAM_MAPS.find(candidate => candidate.key === c.req.query("map"));
    if (!map) return sceneError(400, "Expected a free-roam map");
    const install = venues.requireInstall();
    if (install instanceof Response) return install;
    try {
      let charts = roadCharts.get(install.archive);
      if (!charts) roadCharts.set(install.archive, charts = new Map());
      let index = charts.get(map.key);
      if (!index) charts.set(map.key, index = roadChartIndex(install.archive.entries, map.key));
      const [level, x, z] = ["level", "x", "z"].map(name => c.req.query(name));
      if (level === undefined && x === undefined && z === undefined) {
        return c.json(index, 200, { ...sceneHeaders, "Cache-Control": "private, max-age=3600" });
      }
      const tile = [level, x, z].map(value => (value !== undefined && /^-?\d{1,3}$/.test(value) ? Number(value) : undefined));
      const [tileLevel, tileX, tileZ] = tile;
      if (tileLevel === undefined || tileX === undefined || tileZ === undefined) return sceneError(400, "Expected a road chart level, x and z");
      if (!index.levels[tileLevel]?.some(([ix, iz]) => ix === tileX && iz === tileZ)) return sceneError(404, "EVO road chart tile not found");
      const png = roadChartTilePng(install.archive, map.key, tileLevel, tileX, tileZ);
      return png
        ? new Response(new Uint8Array(png), { headers: { ...sceneHeaders, "Cache-Control": "private, max-age=3600", "Content-Type": "image/png" } })
        : sceneError(422, "Cannot decode EVO road chart tile");
    } catch {
      return sceneError(422, "Cannot read EVO road chart");
    }
  })
  .get(`${scenePrefix}/car.glb`, async c => {
    let install: EvoInstall | undefined;
    try {
      install = venues.install();
      if (!install) return noInstalledCar();
      const car = requestedCarModel(install.archive, c.req.queries("carId"));
      if (car instanceof Response) return car;
      const glb = await install.carModel(car, c.req.query("detail") === "full");
      if (!install.current()) return installationChanged();
      return glb
        ? new Response(glb, { headers: { ...sceneHeaders, "Content-Type": "model/gltf-binary" } })
        : noInstalledCar();
    } catch {
      if (install && !install.current()) return installationChanged();
      return sceneError(422, "Cannot decode installed EVO car");
    }
  })
  // The installed car's default bumpstop range per corner; replay metadata asks for it here so
  // the game archive stays open only in the scene worker.
  .get(`${scenePrefix}/car-bumpstops`, c => {
    try {
      const install = venues.install();
      if (!install) return noInstalledCar();
      const car = requestedCarModel(install.archive, c.req.queries("carId"));
      if (car instanceof Response) return car;
      const bumpstopM = evoCarBumpstops(install.archive, car);
      return bumpstopM ? c.json({ bumpstopM }, 200, sceneHeaders) : noInstalledCar();
    } catch {
      return sceneError(422, "Cannot decode installed EVO car");
    }
  })
  .get(`${scenePrefix}/venue`, c => {
    const trackIds = c.req.queries("trackId");
    const trackId = trackIds?.[0];
    if (trackIds?.length !== 1 || !trackId?.trim() || trackId.length > 512) {
      return sceneError(400, "Expected one EVO track ID");
    }
    // A free-roam world has no circuit layout: scenery follows the Time Attack and sprint routes the caller names.
    const freeRoam = AC_EVO_FREE_ROAM_MAPS.find(candidate => candidate.id === trackId);
    if (freeRoam) {
      const ids = new Set(c.req.query("routeIds")?.split(",").filter(Boolean));
      const routes = getAllAcEvoFreeRoamRoutes(freeRoam).filter(route => ids.has(route.id));
      return routes.length ? serveFreeRoam(freeRoam.key, "all", routes) : sceneError(404, "EVO free-roam route not found");
    }
    // Overhead pictures ask for everything the layout places instead of the scenery near the racing line, one area at a time.
    const complete = c.req.query("complete") === "1";
    const rect = c.req.query("area") === undefined ? undefined : worldRect(c.req.query("area")!.split(","));
    if (rect === null || (rect && !complete)) return sceneError(400, "Expected a world rectangle of a complete EVO venue");
    return venues.serve(install => ({
      key: complete ? `complete:${c.req.query("area") ?? ""}:${trackId}` : trackId,
      buildError: "Cannot index EVO track layout",
      build() {
        const { archive } = install;
        const layout = resolveTrackScene(archive.entries, archive.read, trackId, complete);
        if (!layout) return sceneError(404, "EVO track layout not found");
        let lines: EvoVenueLines = {};
        let seenLayout = false;
        const layoutName = layout.key.slice(layout.key.indexOf("/") + 1).replace(/^layout_/, "");
        const indexed = indexVenue(archive.readIndex ?? archive.read, layout, (data, parent) => {
          lines = seenLayout ? {} : authoredVenueLines(data, parent, layoutName);
          seenLayout = true;
        }, rect);
        if (!lines.raceLine) {
          const ideal = generatedIdealLine(archive.read, layout.idealLine);
          if (ideal) lines.raceLine = ideal;
        }
        return evoVenue(install, indexed, Object.keys(lines).length > 0 ? lines : undefined, undefined, complete ? OVERHEAD_COLOR_PX : undefined);
      },
    }));
  })
  // A free-roam route: only the world scenery within reach of the route's driving path.
  .get(`${scenePrefix}/free-roam-venue`, c => {
    const map = AC_EVO_FREE_ROAM_MAPS.find(candidate => candidate.key === c.req.query("map"));
    const kind = c.req.query("kind");
    if (!map || (kind !== "time-attack" && kind !== "sprint-race")) return sceneError(400, "Expected a free-roam map and route kind");
    const route = getAcEvoFreeRoamRoutes(map, kind).find(candidate => candidate.id === c.req.query("routeId"));
    return route ? serveFreeRoam(map.key, kind, [route]) : sceneError(404, "EVO free-roam route not found");
  })
  .route("/", venues.routes);
