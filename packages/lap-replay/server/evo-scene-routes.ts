import { Hono } from "hono";
import { getAcEvoCarByDisplayName } from "@raceiq/game-ac-evo-metadata/racing/cars/ac-evo";
import { evoCarBumpstops, evoCarGlb } from "./evo-scene/car-glb";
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
  trackId: string;
  resources: EvoSceneResources;
  lines: EvoVenueLines | undefined;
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

export const evoSceneRoutes = new Hono()
  .get(`${scenePrefix}/car.glb`, c => {
    const ids = c.req.queries("carId");
    const id = ids?.[0];
    if (ids?.length !== 1 || !id?.trim() || id.length > 512) return evoSceneError(400, "Expected one EVO car ID");
    const model = getAcEvoCarByDisplayName(id)?.model;
    if (!model || !/^[a-z0-9_]+$/.test(model)) return evoSceneError(404, "No installed EVO car for this recording");
    try {
      const source = sceneSource();
      const glb = source && evoCarGlb(source.archive, model);
      return glb
        ? new Response(glb, { headers: { ...evoSceneHeaders, "Content-Type": "model/gltf-binary" } })
        : evoSceneError(404, "No installed EVO car for this recording");
    } catch {
      return evoSceneError(422, "Cannot decode installed EVO car");
    }
  })
  // The installed car's default bumpstop range per corner; replay metadata asks for it here so
  // the game archive stays open only in the scene worker.
  .get(`${scenePrefix}/car-bumpstops`, c => {
    const ids = c.req.queries("carId");
    const id = ids?.[0];
    if (ids?.length !== 1 || !id?.trim() || id.length > 512) return evoSceneError(400, "Expected one EVO car ID");
    const model = getAcEvoCarByDisplayName(id)?.model;
    if (!model || !/^[a-z0-9_]+$/.test(model)) return evoSceneError(404, "No installed EVO car for this recording");
    try {
      const source = sceneSource();
      const bumpstopM = source && evoCarBumpstops(source.archive, model);
      return bumpstopM ? c.json({ bumpstopM }, 200, evoSceneHeaders) : evoSceneError(404, "No installed EVO car for this recording");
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
        if (scene.trackId === trackId) {
          generation = scene;
          break;
        }
      }
      if (!generation) {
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
        generation = {
          token: crypto.randomUUID(),
          trackId,
          resources: createEvoSceneResources(indexed, source.archive),
          lines: Object.keys(lines).length > 0 ? lines : undefined,
        };
      }
      if (!isCurrent(source)) {
        retireSource(source);
        return evoSceneError(503, "EVO installation changed");
      }
      touchScene(source, generation);
      return Response.json({
        ...generation.resources.directory,
        lines: generation.lines,
        resourceBase: `${scenePrefix}/resources/${generation.token}`,
      }, { headers: evoSceneHeaders });
    } catch {
      return evoSceneError(422, "Cannot index EVO track layout");
    }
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

    const response = generation.resources.resource(kind, id);
    if (kind !== "cell" && !isCurrent(source)) {
      retireSource(source);
      return evoSceneError(404, "EVO scene generation expired");
    }
    if (response.ok) touchScene(source, generation);
    return response;
  });
