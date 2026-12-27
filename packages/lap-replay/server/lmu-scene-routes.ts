import { Hono } from "hono";
import { archiveIdentity } from "./evo-scene-install";
import { gameInstallRevision } from "./game-install-settings";
import { lmuSceneResources } from "./lmu-scene-resources";
import { lmuDirectoryOverride, lmuGameRoots, lmuInstallIdentity, lmuLocationsDirectory } from "./lmu-scene/install";
import { findLmuLayout, lmuLayoutIndex, type LmuLayoutIndex } from "./lmu-scene/layouts";
import { sceneError, sceneHeaders } from "./scene-engine/packet";
import { decodeSceneOnPool } from "./scene-engine/scene-job-tokens";
import { createSceneVenues, type SceneInstall } from "./scene-engine/venues";

const prefix = "/api/replay/lmu-scene";
const MAX_TRACK_ID_LENGTH = 200;

interface LmuInstall extends SceneInstall {
  layouts: LmuLayoutIndex;
}

const venues = createSceneVenues<LmuInstall>({
  name: "Le Mans Ultimate",
  prefix,
  maxScenes: 2,
  open() {
    const override = lmuDirectoryOverride();
    const installRevision = gameInstallRevision("lmu");
    for (const root of lmuGameRoots(override)) {
      const locations = lmuLocationsDirectory(root);
      if (!locations) continue;
      const identity = lmuInstallIdentity(locations);
      return {
        layouts: lmuLayoutIndex(locations),
        current: () => installRevision === gameInstallRevision("lmu")
          && override === lmuDirectoryOverride()
          && lmuInstallIdentity(locations) === identity,
      };
    }
  },
});

export const lmuSceneRoutes = new Hono()
  .get(`${prefix}/car.glb`, c => {
    const ids = c.req.queries("carId");
    if (ids?.length !== 1 || !ids[0]?.trim()) return sceneError(400, "Expected one Le Mans Ultimate car ID");
    // The game's car bodies are protected, so the viewer always uses its bundled model.
    return new Response(null, { status: 204, headers: sceneHeaders });
  })
  .get(`${prefix}/venue`, c => {
    const ids = c.req.queries("trackId");
    const id = ids?.[0]?.trim();
    if (ids?.length !== 1 || !id || id.length > MAX_TRACK_ID_LENGTH || /\p{Cc}/u.test(id)) return sceneError(400, "Expected one Le Mans Ultimate track ID");
    return venues.serve(install => {
      const layout = findLmuLayout(install.layouts, id);
      const identity = layout && archiveIdentity(layout.archive);
      if (!layout || !identity) return sceneError(404, "Le Mans Ultimate track layout not installed");
      return {
        key: `${layout.id}|${identity}`,
        current: () => archiveIdentity(layout.archive) === identity,
        buildError: "Cannot decode Le Mans Ultimate track layout",
        build: async () => ({
          resources: lmuSceneResources(await decodeSceneOnPool("lmu-venue", { archive: layout.archive, collision: layout.collision })),
        }),
      };
    });
  })
  .route("/", venues.routes);
