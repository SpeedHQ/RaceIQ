import { statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { Hono } from "hono";
import { archiveIdentity, steamGameDirectories } from "./evo-scene-install";
import { evoSceneError, evoSceneHeaders } from "./evo-scene-resources";
import { f1CarGlb } from "./f1-car-glb";
import { loadF1SceneGeometry } from "./f1-scene-geometry";
import { f1SceneResources, meshBounds } from "./f1-scene-resources";
import { loadF1SceneTextures } from "./f1-scene-texture";

// UDP layout ordinals are not directory names. Short and historical layouts must not load their GP counterparts.
const folders: Readonly<Record<string, string>> = {
  0: "melbourne", 2: "shanghai", 3: "bahrain", 4: "catalunya", 5: "monaco", 6: "montreal", 7: "silverstone",
  9: "hungaroring", 10: "spa_francorchamps", 11: "monza", 12: "singapore", 13: "suzuka", 14: "abu_dhabi",
  15: "texas", 16: "brazil", 17: "austria", 19: "mexico", 20: "baku", 26: "zandvoort", 27: "imola",
  29: "jeddah", 30: "miami", 31: "las_vegas", 32: "losail", 39: "silverstone_reverse", 40: "austria_reverse",
  41: "zandvoort_reverse", 42: "madrid",
};
const prefix = "/api/replay/f1-scene";
function* gameRoots() {
  const override = process.env.F1_25_DIR;
  for (const root of override === undefined ? steamGameDirectories("F1 25") : [override]) {
    if (!isAbsolute(root) || (process.platform === "win32" && !/^[A-Za-z]:[\\/]/.test(root))) continue;
    yield root;
  }
}
function findTracks() {
  for (const root of gameRoots()) {
    const path = join(root, "2025_asset_groups", "environment_package", "tracks");
    if (statSync(path, { throwIfNoEntry: false })?.isDirectory()) return path;
  }
}

async function load(common: string, variant?: string) {
  const geometry = await loadF1SceneGeometry(common, variant);
  const materials = new Set<string>(), priority = new Set<string>();
  for (const mesh of geometry.meshes) {
    for (const group of mesh.groups ?? []) {
      materials.add(group.material);
      if (mesh.kind === "road" || mesh.kind === "kerb") priority.add(group.material);
    }
  }
  const textures = await loadF1SceneTextures(common, variant, materials, priority);
  return f1SceneResources({ ...geometry, textures, bounds: geometry.meshes.map(mesh => meshBounds(mesh.positions)) });
}

let car: { identity: string; glb: ReturnType<typeof f1CarGlb> } | undefined;

async function installedCar(): Promise<Response> {
  for (const root of gameRoots()) {
    const carErp = join(root, "2025_asset_groups", "f1_2025_vehicle_package", "teams", "mclaren", "wep", "mclaren.erp");
    const identity = archiveIdentity(carErp);
    if (!identity) continue;
    const entry = car?.identity === identity ? car : (car = { identity, glb: f1CarGlb(carErp) });
    try {
      return new Response(await entry.glb as Uint8Array<ArrayBuffer>, { headers: { ...evoSceneHeaders, "Content-Type": "model/gltf-binary" } });
    } catch {
      if (car === entry) car = undefined;
      return evoSceneError(422, "Cannot decode installed F1 car");
    }
  }
  return evoSceneError(404, "F1 25 McLaren not installed");
}

type Source = { token: string; override: string | undefined; common: string; variant: string; identity: string; ready: boolean; resources: ReturnType<typeof load> };
const sources = new Map<string, Source>();
function identity(common: string, variant: string) {
  const id = archiveIdentity(common);
  return id && `${id}|${archiveIdentity(variant) ?? ""}`;
}
function current(source: Source) {
  return source.override === process.env.F1_25_DIR && source.identity === identity(source.common, source.variant);
}

export const f1SceneRoutes = new Hono()
  .get(`${prefix}/car.glb`, installedCar)
  .get(`${prefix}/venue`, async c => {
    const ids = c.req.queries("trackId");
    const id = ids?.[0];
    if (ids?.length !== 1 || !id || !/^(0|[1-9]\d{0,2})$/.test(id)) return evoSceneError(400, "Expected one F1 track ordinal");
    const folder = folders[id];
    if (!folder) return evoSceneError(404, "No installed F1 layout for this ordinal");
    let root: string | undefined;
    try { root = findTracks(); } catch { /* The installation may have moved. */ }
    if (!root) return evoSceneError(503, "F1 installation unavailable");
    const dir = join(root, folder, "wep");
    const common = join(dir, `${folder}_common.erp`), variant = join(dir, `${folder}_f1.erp`);
    const key = identity(common, variant);
    if (!key) return evoSceneError(404, "F1 track layout not installed");
    let source = [...sources.values()].find(s => s.common === common && s.identity === key && s.override === process.env.F1_25_DIR);
    if (!source) {
      if (sources.size >= 2) {
        const idle = [...sources.values()].find(s => s.ready);
        if (!idle) return evoSceneError(503, "F1 scene readers are busy");
        sources.delete(idle.token);
      }
      const token = crypto.randomUUID();
      source = { token, override: process.env.F1_25_DIR, common, variant, identity: key, ready: false,
        resources: load(common, archiveIdentity(variant) ? variant : undefined) };
      sources.set(source.token, source);
    }
    try {
      const { directory } = await source.resources;
      source.ready = true;
      if (!current(source) || !sources.has(source.token)) {
        sources.delete(source.token);
        return evoSceneError(503, "F1 scene changed during loading");
      }
      return Response.json({ ...directory, resourceBase: `${prefix}/resources/${source.token}` }, { headers: evoSceneHeaders });
    } catch {
      sources.delete(source.token);
      return evoSceneError(422, "Cannot decode F1 track layout");
    }
  })
  .get(`${prefix}/resources/:token/:kind/:id`, async c => {
    const { token, kind, id } = c.req.param();
    const source = sources.get(token);
    if (!source || !current(source)) { sources.delete(token); return evoSceneError(404, "F1 scene expired"); }
    return (await source.resources).resource(kind, id);
  });
