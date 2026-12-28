import { percentileSorted } from "@raceiq/analysis-core/racing/laps/percentile";
import { replayRoutes } from "@raceiq/lap-replay/server";

/** The replay viewer's own request concurrency. */
const CONCURRENT_ASSETS = 4;

const SCENES = [
  { gameId: "ac-evo", route: "evo-scene", trackIds: ['["Brands Hatch","GP"]'] },
  { gameId: "f1-2025", route: "f1-scene", trackIds: ["19"] },
  { gameId: "fm-2023", route: "fm-scene", trackIds: ["5", "860"] },
] as const;

export type SceneMeasurement =
  | { status: "measured"; gameId: string; venueMs: number; assets: number; failedAssets: number; medianMs: number; p95Ms: number }
  | { status: "not-measured"; reason: string };

interface Venue {
  cells: string[];
  meshCount: number;
  resourceBase: string;
}

async function requestBytes(path: string): Promise<ArrayBuffer | null> {
  const response = await replayRoutes.request(path);
  const body = await response.arrayBuffer();
  return response.ok ? body : null;
}

function cellMeshIds(cell: ArrayBuffer, meshCount: number): number[] {
  const view = new DataView(cell);
  const ids: number[] = [];
  for (let offset = 0; offset + 8 <= view.byteLength;) {
    const id = view.getUint32(offset, true);
    const placements = view.getUint32(offset + 4, true);
    offset += 8 + placements * 64;
    if (id >= meshCount || placements === 0 || offset > view.byteLength) break;
    ids.push(id);
  }
  return ids;
}

function meshMaterialIds(mesh: ArrayBuffer): number[] {
  const headerBytes = new DataView(mesh).getUint32(0, true);
  const { groups } = JSON.parse(new TextDecoder().decode(new Uint8Array(mesh, 4, headerBytes))) as { groups?: { material: number }[] };
  return groups?.map((group) => group.material) ?? [];
}

async function venueMeshIds(venue: Venue, limit: number): Promise<number[]> {
  const ids = new Set<number>();
  for (const cell of new Set(["base", ...venue.cells])) {
    const body = await requestBytes(`${venue.resourceBase}/cell/${cell}`);
    for (const id of body ? cellMeshIds(body, venue.meshCount) : []) ids.add(id);
    if (ids.size >= limit) break;
  }
  return [...ids].slice(0, limit);
}

/** Loads distinct meshes, then the materials they use, because repeated assets may come from a cache. */
async function loadAssets(venue: Venue, limitPerKind: number): Promise<{ latencies: number[]; failed: number }> {
  const latencies: number[] = [];
  let failed = 0;
  const materials = new Set<number>();

  async function loadAll(kind: "mesh" | "material", ids: readonly number[]): Promise<void> {
    let next = 0;
    await Promise.all(Array.from({ length: CONCURRENT_ASSETS }, async () => {
      while (next < ids.length) {
        const id = ids[next++]!;
        const started = performance.now();
        const body = await requestBytes(`${venue.resourceBase}/${kind}/${id}`);
        if (!body) {
          failed++;
          continue;
        }
        latencies.push(performance.now() - started);
        if (kind === "mesh") for (const material of meshMaterialIds(body)) materials.add(material);
      }
    }));
  }

  await loadAll("mesh", await venueMeshIds(venue, limitPerKind));
  await loadAll("material", [...materials].slice(0, limitPerKind));
  return { latencies, failed };
}

/** Uses the first installed game whose track loads. The user's chosen game folders are not visible here, because DATA_DIR is temporary. */
export async function measureScene(limitPerKind: number): Promise<SceneMeasurement> {
  const reasons: string[] = [];
  for (const { gameId, route, trackIds } of SCENES) {
    const status = await replayRoutes.request(`/api/replay/game-installs/${gameId}`);
    if (!status.ok || !(await status.json() as { detected: boolean }).detected) {
      reasons.push(`${gameId} not installed`);
      continue;
    }
    for (const trackId of trackIds) {
      const started = performance.now();
      const response = await replayRoutes.request(`/api/replay/${route}/venue?trackId=${encodeURIComponent(trackId)}`);
      const venue = await response.json() as Venue;
      const venueMs = performance.now() - started;
      if (!response.ok) {
        reasons.push(`${gameId} track ${trackId}: HTTP ${response.status}`);
        continue;
      }
      const { latencies, failed } = await loadAssets(venue, limitPerKind);
      if (latencies.length === 0) {
        reasons.push(`${gameId} track ${trackId}: no asset loaded`);
        continue;
      }
      latencies.sort((a, b) => a - b);
      return {
        status: "measured", gameId, venueMs, assets: latencies.length, failedAssets: failed,
        medianMs: percentileSorted(latencies, 0.5), p95Ms: percentileSorted(latencies, 0.95),
      };
    }
  }
  return { status: "not-measured", reason: reasons.join("; ") };
}
