import { Hono } from "hono";
import { getAcEvoCarByDisplayName } from "@raceiq/game-ac-evo-metadata/racing/cars/ac-evo";
import { getAcEvoFreeRoamRoutes, type TimeAttackRoute } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";
import { AC_EVO_FREE_ROAM_MAPS } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { groundResponse } from "./evo-scene/ground-tile";
import { groundDirectory, type GroundField } from "./evo-scene/ground";
import { evoCarBumpstops, evoCarGlb } from "./evo-scene/car-glb";
import { indexFreeRoamRoutes } from "./evo-scene/free-roam";
import { resolveTrackScene } from "./evo-scene/layouts";
import { authoredVenueLines, generatedIdealLine, type EvoVenueLines } from "./evo-scene/venue-lines";
import { indexVenue } from "./evo-scene/world";
import {
  archiveIdentity, evoArchiveOverride, findEvoSceneArchive, openEvoSceneArchive,
  type EvoSceneArchive,
} from "./evo-scene-install";
import { createEvoSceneResources, evoSceneError, evoSceneHeaders, type EvoSceneResources } from "./evo-scene-resources";
import { gameInstallRevision } from "./game-install-settings";

const scenePrefix = "/api/replay/evo-scene";
const maxScenes = 4;
const tokenPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

interface SceneGeneration {
  token: string;
  /** Cache key: a circuit's track ID, or `free-roam:<map>:<kind>:<route>`. */
  key: string;
  resources: EvoSceneResources;
  lines: EvoVenueLines | undefined;
  /** Aerial-photo ground under a free-roam route. */
  ground?: GroundField;
  /** Free-roam routes the scenery follows: driving path and gates, in world x/z. */
  routes?: Pick<TimeAttackRoute, "gates" | "path">[];
}

interface SceneSource {
  archiveOverride: string | undefined;
  installRevision: number;
  path: string;
  identity: string;
  archive: EvoSceneArchive;
  scenes: Map<string, SceneGeneration>;
}

let active: SceneSource | undefined;

function isCurrent(source: SceneSource): boolean {
  return source.installRevision === gameInstallRevision("ac-evo")
    && source.archiveOverride === evoArchiveOverride() && archiveIdentity(source.path) === source.identity;
}

function retireSource(source: SceneSource): void {
  active = undefined;
  try { source.archive.close(); } catch { /* Retired generations must stay inaccessible. */ }
}

function sceneSource(): SceneSource | undefined {
  if (active) {
    if (isCurrent(active)) return active;
    retireSource(active);
  }
  const archiveOverride = evoArchiveOverride();
  const path = findEvoSceneArchive(archiveOverride);
  if (!path) return;
  const identity = archiveIdentity(path);
  if (!identity) return;
  active = { archiveOverride, installRevision: gameInstallRevision("ac-evo"), path, identity, archive: openEvoSceneArchive(path), scenes: new Map() };
  return active;
}

function touchScene(source: SceneSource, generation: SceneGeneration): void {
  source.scenes.delete(generation.token);
  source.scenes.set(generation.token, generation);
  if (source.scenes.size > maxScenes) source.scenes.delete(source.scenes.keys().next().value!);
}

const noInstalledCar = () => evoSceneError(404, "No installed EVO car for this recording");

/** The installed car's model for a single `carId` query value, or the error response to return. */
function requestedCarModel(ids: string[] | undefined): string | Response {
  const id = ids?.[0];
  if (ids?.length !== 1 || !id?.trim() || id.length > 512) return evoSceneError(400, "Expected one EVO car ID");
  const model = getAcEvoCarByDisplayName(id)?.model;
  return model && /^[a-z0-9_]+$/.test(model) ? model : noInstalledCar();
}

/**
 * Answer a venue request from the generation cached under `key`, building (and indexing) it with `build` on a miss.
 * `build` returns the error response to send when the scene cannot be resolved.
 */
function serveVenue(
  key: string,
  build: (source: SceneSource) => Pick<SceneGeneration, "resources" | "lines"> | Response,
  indexError: string,
): Response {
  let source: SceneSource | undefined;
  try {
    source = sceneSource();
  } catch {
    return evoSceneError(503, "Cannot open EVO installation");
  }
  if (!source) return evoSceneError(503, "EVO installation unavailable");

  try {
    let generation: SceneGeneration | undefined;
    for (const scene of source.scenes.values()) {
      if (scene.key === key) {
        generation = scene;
        break;
      }
    }
    if (!generation) {
      const built = build(source);
      if (built instanceof Response) return built;
      generation = { token: crypto.randomUUID(), key, ...built };
    }
    if (!isCurrent(source)) {
      retireSource(source);
      return evoSceneError(503, "EVO installation changed");
    }
    touchScene(source, generation);
    return Response.json({
      ...generation.resources.directory,
      lines: generation.lines,
      ground: generation.ground && groundDirectory(generation.ground),
      routes: generation.routes,
      resourceBase: `${scenePrefix}/resources/${generation.token}`,
    }, { headers: evoSceneHeaders });
  } catch {
    return evoSceneError(422, indexError);
  }
}

function serveFreeRoam(map: string, kind: string, routes: readonly TimeAttackRoute[]): Response {
  const key = `free-roam:${map}:${kind}:${routes.map(route => route.id).sort().join("+")}`;
  return serveVenue(key, source => {
    const indexed = indexFreeRoamRoutes(source.archive, map, routes);
    return {
      resources: createEvoSceneResources(indexed, source.archive), ground: indexed.ground, lines: undefined,
      routes: routes.map(({ gates, path }) => ({ gates, path })),
    };
  }, "Cannot index EVO free-roam route");
}

export const evoSceneRoutes = new Hono()
  .get(`${scenePrefix}/car.glb`, c => {
    const car = requestedCarModel(c.req.queries("carId"));
    if (car instanceof Response) return car;
    try {
      const source = sceneSource();
      const glb = source && evoCarGlb(source.archive, car);
      return glb
        ? new Response(glb, { headers: { ...evoSceneHeaders, "Content-Type": "model/gltf-binary" } })
        : noInstalledCar();
    } catch {
      return evoSceneError(422, "Cannot decode installed EVO car");
    }
  })
  // The installed car's default bumpstop range per corner; replay metadata asks for it here so
  // the game archive stays open only in the scene worker.
  .get(`${scenePrefix}/car-bumpstops`, c => {
    const car = requestedCarModel(c.req.queries("carId"));
    if (car instanceof Response) return car;
    try {
      const source = sceneSource();
      const bumpstopM = source && evoCarBumpstops(source.archive, car);
      return bumpstopM ? c.json({ bumpstopM }, 200, evoSceneHeaders) : noInstalledCar();
    } catch {
      return evoSceneError(422, "Cannot decode installed EVO car");
    }
  })
  .get(`${scenePrefix}/venue`, c => {
    const trackIds = c.req.queries("trackId");
    const trackId = trackIds?.[0];
    if (trackIds?.length !== 1 || !trackId?.trim() || trackId.length > 512) {
      return evoSceneError(400, "Expected one EVO track ID");
    }
    // A free-roam world has no circuit layout: scenery follows the Time Attack routes the caller names.
    const freeRoam = AC_EVO_FREE_ROAM_MAPS.find(candidate => candidate.id === trackId);
    if (freeRoam) {
      const ids = new Set(c.req.query("routeIds")?.split(",").filter(Boolean));
      const routes = getAcEvoFreeRoamRoutes(freeRoam, "time-attack").filter(route => ids.has(route.id));
      return routes.length ? serveFreeRoam(freeRoam.key, "time-attack", routes) : evoSceneError(404, "EVO free-roam route not found");
    }
    return serveVenue(trackId, source => {
      const layout = resolveTrackScene(source.archive.entries, source.archive.read, trackId);
      if (!layout) return evoSceneError(404, "EVO track layout not found");
      let lines: EvoVenueLines = {};
      let seenLayout = false;
      const layoutName = layout.key.slice(layout.key.indexOf("/") + 1).replace(/^layout_/, "");
      const indexed = indexVenue(source.archive.readIndex ?? source.archive.read, layout, (data, parent) => {
        lines = seenLayout ? {} : authoredVenueLines(data, parent, layoutName);
        seenLayout = true;
      });
      if (!lines.raceLine) {
        const ideal = generatedIdealLine(source.archive.read, layout.idealLine);
        if (ideal) lines.raceLine = ideal;
      }
      return { resources: createEvoSceneResources(indexed, source.archive), lines: Object.keys(lines).length > 0 ? lines : undefined };
    }, "Cannot index EVO track layout");
  })
  // A free-roam route: only the world scenery within reach of the route's driving path.
  .get(`${scenePrefix}/free-roam-venue`, c => {
    const map = AC_EVO_FREE_ROAM_MAPS.find(candidate => candidate.key === c.req.query("map"));
    const kind = c.req.query("kind");
    if (!map || (kind !== "time-attack" && kind !== "sprint-race")) return evoSceneError(400, "Expected a free-roam map and route kind");
    const route = getAcEvoFreeRoamRoutes(map, kind).find(candidate => candidate.id === c.req.query("routeId"));
    return route ? serveFreeRoam(map.key, kind, [route]) : evoSceneError(404, "EVO free-roam route not found");
  })
  .get(`${scenePrefix}/resources/:token/:kind/:id`, c => {
    const { token, kind, id } = c.req.param();
    if (token.length !== 36 || !tokenPattern.test(token)) return evoSceneError(400, "Invalid EVO scene token");
    const source = active;
    const generation = source?.scenes.get(token);
    if (!source || !generation) return evoSceneError(404, "EVO scene generation not found");
    if (!isCurrent(source)) {
      retireSource(source);
      return evoSceneError(404, "EVO scene generation expired");
    }

    const response = kind === "ground" && generation.ground
      ? groundResponse(source.archive, generation.ground, id)
      : generation.resources.resource(kind, id);
    if (kind !== "cell" && !isCurrent(source)) {
      retireSource(source);
      return evoSceneError(404, "EVO scene generation expired");
    }
    if (response.ok) touchScene(source, generation);
    return response;
  });
