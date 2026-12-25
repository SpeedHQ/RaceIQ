import { Hono } from "hono";
import { fmMirrorsX } from "@raceiq/game-fm-2023-metadata/racing/tracks/frame";
import { archiveIdentity } from "./evo-scene-install";
import { fmCarGlb, fmCarIndex } from "./fm-scene/car-glb";
import { FmDedupe } from "./fm-scene/dedupe";
import { fmDirectoryOverride, fmDedupePath, fmGameRoots, fmInstallIdentity, fmTracksDirectory } from "./fm-scene/install";
import { fmLayoutIndex, type FmLayout } from "./fm-scene/layouts";
import { fmVenueIndex } from "./fm-scene/venue";
import { decodeSceneOnPool } from "./scene-engine/scene-job-tokens";
import { fmSceneResources } from "./fm-scene-resources";
import { gameInstallRevision } from "./game-install-settings";
import { sceneError, sceneHeaders } from "./scene-engine/packet";
import { createSceneVenues, type SceneInstall } from "./scene-engine/venues";

const prefix = "/api/replay/fm-scene";

interface FmInstall extends SceneInstall {
  root: string;
  tracks: string;
  identity: string;
  layouts: Map<number, FmLayout>;
}

const venues = createSceneVenues<FmInstall>({
  name: "Forza Motorsport",
  prefix,
  maxScenes: 2,
  open() {
    const override = fmDirectoryOverride();
    const installRevision = gameInstallRevision("fm-2023");
    for (const root of fmGameRoots(override)) {
      const tracks = fmTracksDirectory(root);
      if (!tracks) continue;
      const identity = fmInstallIdentity(root);
      const layouts = fmLayoutIndex(root, tracks);
      return {
        root,
        tracks,
        identity,
        layouts,
        current: () => installRevision === gameInstallRevision("fm-2023")
          && override === fmDirectoryOverride()
          && fmTracksDirectory(root) === tracks
          && fmInstallIdentity(root) === identity,
      };
    }
  },
});

let cachedCars: { install: FmInstall; index: Map<number, string> } | undefined;
const glbCache = new Map<string, Uint8Array>();
const glbHeaders = { ...sceneHeaders, "Content-Type": "model/gltf-binary" };

function rememberGlb(key: string, glb: Uint8Array): void {
  glbCache.delete(key);
  glbCache.set(key, glb);
  if (glbCache.size > 4) {
    const oldest = glbCache.keys().next().value;
    if (oldest !== undefined) glbCache.delete(oldest);
  }
}

export const fmSceneRoutes = new Hono()
  .get(`${prefix}/car.glb`, async c => {
    const ids = c.req.queries("carId");
    const id = ids?.[0];
    if (ids?.length !== 1 || !id || !/^[1-9]\d{0,5}$/.test(id)) return sceneError(400, "Expected one Forza Motorsport car ordinal");
    let install: FmInstall | undefined;
    try {
      install = venues.install();
    } catch {
      return sceneError(503, "Cannot open Forza Motorsport installation");
    }
    // Installed car geometry is optional; RaceIQ already has a catalog fallback.
    if (!install) return new Response(null, { status: 204, headers: sceneHeaders });
    let index = cachedCars?.install === install ? cachedCars.index : undefined;
    if (!index) {
      try {
        index = fmCarIndex(install.root);
      } catch {
        return sceneError(404, "Forza Motorsport car not installed");
      }
      cachedCars = { install, index };
    }
    const carZip = index.get(Number(id));
    if (!carZip) return sceneError(404, "Forza Motorsport car not installed");
    const dedupePath = fmDedupePath(install.root);
    const carIdentity = archiveIdentity(carZip);
    if (!carIdentity) return sceneError(404, "Forza Motorsport car not installed");
    const cacheKey = `${id}|${carIdentity}|${archiveIdentity(dedupePath) ?? ""}`;
    const cached = glbCache.get(cacheKey);
    if (cached) {
      glbCache.delete(cacheKey);
      glbCache.set(cacheKey, cached);
      return new Response(cached as Uint8Array<ArrayBuffer>, { headers: glbHeaders });
    }
    try {
      const dedupe = FmDedupe.open(dedupePath);
      let glb: Uint8Array | undefined;
      try {
        glb = fmCarGlb(carZip, dedupe, install.root);
      } finally {
        dedupe.close();
      }
      if (!glb) return sceneError(404, "Forza Motorsport car not installed");
      if (!install.current()) return sceneError(503, "Forza Motorsport installation changed");
      rememberGlb(cacheKey, glb);
      return new Response(glb as Uint8Array<ArrayBuffer>, { headers: glbHeaders });
    } catch {
      glbCache.delete(cacheKey);
      return sceneError(422, "Cannot decode installed Forza Motorsport car");
    }
  })
  .get(`${prefix}/venue`, c => {
    const ids = c.req.queries("trackId");
    const id = ids?.[0];
    if (ids?.length !== 1 || !id || !/^(0|[1-9]\d{0,4})$/.test(id)) return sceneError(400, "Expected one Forza Motorsport track ordinal");
    return venues.serve(install => {
      const layout = install.layouts.get(Number(id));
      if (!layout) return sceneError(404, "Forza Motorsport track layout not installed");
      const binIdentity = archiveIdentity(layout.binZip);
      const ribbonIdentity = archiveIdentity(layout.ribbonZip);
      if (!binIdentity || !ribbonIdentity) return sceneError(404, "Forza Motorsport track layout not installed");
      const mirrorX = fmMirrorsX(layout.ordinal);
      return {
        key: `${layout.venue}/${layout.ribbon}|${binIdentity}|${ribbonIdentity}|${mirrorX ? 1 : 0}`,
        current: () => archiveIdentity(layout.binZip) === binIdentity && archiveIdentity(layout.ribbonZip) === ribbonIdentity,
        buildError: "Cannot decode Forza Motorsport track layout",
        build: async () => {
          const index = await fmVenueIndex(install.root, layout, decodeSceneOnPool, mirrorX);
          return { resources: fmSceneResources(index) };
        },
      };
    });
  })
  .route("/", venues.routes);
