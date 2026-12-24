import { join } from "node:path";
import { Hono } from "hono";
import { archiveIdentity } from "./evo-scene-install";
import { f1CarArchive, f1DirectoryOverride, f1GameRoots, f1TracksDirectory } from "./f1-scene-install";
import { gameInstallRevision } from "./game-install-settings";
import { f1CarGlb } from "./f1-car-glb";
import { f1SceneResources } from "./f1-scene-resources";
import { decodeSceneOnPool } from "./scene-engine/scene-decode-pool";
import { sceneError, sceneHeaders } from "./scene-engine/packet";
import { createSceneVenues, type SceneInstall } from "./scene-engine/venues";

// UDP layout ordinals are not directory names. Short and historical layouts must not load their GP counterparts.
const folders: Readonly<Record<string, string>> = {
  0: "melbourne", 2: "shanghai", 3: "bahrain", 4: "catalunya", 5: "monaco", 6: "montreal", 7: "silverstone",
  9: "hungaroring", 10: "spa_francorchamps", 11: "monza", 12: "singapore", 13: "suzuka", 14: "abu_dhabi",
  15: "texas", 16: "brazil", 17: "austria", 19: "mexico", 20: "baku", 26: "zandvoort", 27: "imola",
  29: "jeddah", 30: "miami", 31: "las_vegas", 32: "losail", 39: "silverstone_reverse", 40: "austria_reverse",
  41: "zandvoort_reverse", 42: "madrid",
};
const prefix = "/api/replay/f1-scene";

interface F1Install extends SceneInstall {
  tracks: string;
}

const venues = createSceneVenues<F1Install>({
  name: "F1",
  prefix,
  // Each circuit holds its decoded geometry in memory.
  maxScenes: 2,
  open() {
    const override = f1DirectoryOverride();
    const installRevision = gameInstallRevision("f1-2025");
    for (const root of f1GameRoots(override)) {
      const tracks = f1TracksDirectory(root);
      if (tracks) {
        return {
          tracks,
          current: () => installRevision === gameInstallRevision("f1-2025")
            && override === f1DirectoryOverride() && f1TracksDirectory(root) === tracks,
        };
      }
    }
  },
});

let car: { identity: string; glb: ReturnType<typeof f1CarGlb> } | undefined;

async function installedCar(): Promise<Response> {
  for (const root of f1GameRoots()) {
    const carErp = f1CarArchive(root);
    const identity = archiveIdentity(carErp);
    if (!identity) continue;
    const entry = car?.identity === identity ? car : (car = { identity, glb: f1CarGlb(carErp) });
    try {
      return new Response(await entry.glb as Uint8Array<ArrayBuffer>, { headers: { ...sceneHeaders, "Content-Type": "model/gltf-binary" } });
    } catch {
      if (car === entry) car = undefined;
      return sceneError(422, "Cannot decode installed F1 car");
    }
  }
  return sceneError(404, "F1 25 McLaren not installed");
}

function identity(common: string, variant: string) {
  const id = archiveIdentity(common);
  return id && `${id}|${archiveIdentity(variant) ?? ""}`;
}

export const f1SceneRoutes = new Hono()
  .get(`${prefix}/car.glb`, installedCar)
  .get(`${prefix}/venue`, c => {
    const ids = c.req.queries("trackId");
    const id = ids?.[0];
    if (ids?.length !== 1 || !id || !/^(0|[1-9]\d{0,2})$/.test(id)) return sceneError(400, "Expected one F1 track ordinal");
    const folder = folders[id];
    if (!folder) return sceneError(404, "No installed F1 layout for this ordinal");
    return venues.serve(({ tracks }) => {
      const dir = join(tracks, folder, "wep");
      const common = join(dir, `${folder}_common.erp`), variant = join(dir, `${folder}_f1.erp`);
      const installed = identity(common, variant);
      if (!installed) return sceneError(404, "F1 track layout not installed");
      return {
        key: `${common}|${installed}`,
        current: () => identity(common, variant) === installed,
        buildError: "Cannot decode F1 track layout",
        build: async () => ({
          resources: f1SceneResources(await decodeSceneOnPool("f1-circuit", { common, variant: archiveIdentity(variant) ? variant : undefined })),
        }),
      };
    });
  })
  .route("/", venues.routes);
