import { sceneApis } from "@raceiq/scene-3d/rendering/venue-source";
import { LOCAL_ONLY_PATH } from "@raceiq/shared/platform/http/local-only-path";
import { expect, test } from "bun:test";
import { createWarmSceneryRequest } from "../../ui/replay-scenery-assets";
import { preloadReplayScenery, takeReplaySceneryPreload } from "../../ui/useReplaySceneryPreload";
import type { SpectateSceneFetch } from "../../ui/spectate-scene-worker-protocol";

const evo = "/api/replay/evo-scene";
const f1 = "/api/replay/f1-scene";
const manifest = (resourceBase: string) => Response.json({
  cells: ["base"], cellSize: 10, meshCount: 1, roadBounds: [0, 0, 0, 1, 1, 1], resourceBase,
});

function placements(...ids: number[]) {
  const data = new ArrayBuffer(ids.length * 72);
  const batch = new DataView(data);
  for (const [index, id] of ids.entries()) {
    batch.setUint32(index * 72, id, true);
    batch.setUint32(index * 72 + 4, 1, true);
  }
  return data;
}

function meshPacket(...ids: number[]) {
  const header = new TextEncoder().encode(JSON.stringify({ groups: ids.map(material => ({ material })) }));
  const data = new Uint8Array(4 + Math.ceil(header.byteLength / 4) * 4);
  new DataView(data.buffer).setUint32(0, header.byteLength, true);
  data.set(header, 4);
  return data;
}

test("saved scenery off, missing track, and unsupported games never request a venue", () => {
  const requests: string[] = [];
  const request: SpectateSceneFetch = async path => {
    requests.push(path);
    return new Response(null, { status: 500 });
  };
  expect(preloadReplayScenery(request, "ac-evo", "track", false, "textured")).toBeUndefined();
  expect(preloadReplayScenery(request, "f1-2025", null, true, "textured")).toBeUndefined();
  expect(preloadReplayScenery(request, "iracing", "track", true, "textured")).toBeUndefined();
  expect(takeReplaySceneryPreload(request, "ac-evo", "track")).toBeUndefined();
  expect(requests).toEqual([]);
});

test.each([{ game: "ac-evo", track: "track/layout", api: evo }, { game: "f1-2025", track: "0", api: f1 }])(
  "warms the manifest and base, then hands off an in-flight result without another request: %p",
  async ({ game, track, api }) => {
    const resourceBase = `${api}/resources/token`;
    const venuePath = `${api}/venue?trackId=${encodeURIComponent(track)}`;
    const basePath = `${resourceBase}/cell/base`;
    const response = Promise.withResolvers<Response>();
    const baseStarted = Promise.withResolvers<void>();
    const requests: { path: string; mode: RequestMode | undefined }[] = [];
    const sameOrigin = (path: string) => ({ path, mode: "same-origin" });
    const request: SpectateSceneFetch = async (path, init) => {
      requests.push({ path, mode: init?.mode });
      if (path === venuePath) return manifest(resourceBase);
      baseStarted.resolve();
      return response.promise;
    };
    const release = preloadReplayScenery(request, game, track, true, "textured")!;
    expect(requests).toEqual([sameOrigin(venuePath)]);
    const releaseSecond = preloadReplayScenery(request, game, track, true, "textured")!;
    await baseStarted.promise;
    expect(requests).toEqual([sameOrigin(venuePath), sameOrigin(basePath)]);
    const warm = takeReplaySceneryPreload(request, game, track)!;
    expect(takeReplaySceneryPreload(request, game, track)).toBeUndefined();
    release();
    releaseSecond();
    response.resolve(new Response(Uint8Array.of(1, 2, 3)));
    const result = await warm.result;
    if ("failure" in result) throw new Error(result.failure);
    expect(warm.abort.signal.aborted).toBe(false);
    expect(result.resourceBase).toBe(resourceBase);
    expect([...new Uint8Array(result.base)]).toEqual([1, 2, 3]);
    expect(requests).toEqual([sameOrigin(venuePath), sameOrigin(basePath)]);
  },
);

test.each(["textured", "wireframe"] as const)("%s warms actual meshes before telemetry, then reuses completed and in-flight packets", async style => {
  const venuePath = `${evo}/venue?trackId=track`;
  const resourceBase = `${evo}/resources/token`;
  const basePath = `${resourceBase}/cell/base`;
  const mesh = (id: number) => `${resourceBase}/mesh/${id}`;
  const material = `${resourceBase}/material/7`;
  const materialStarted = Promise.withResolvers<void>();
  const lastMeshStarted = Promise.withResolvers<void>();
  const heldMesh = Promise.withResolvers<Response>();
  const staleMesh = Promise.withResolvers<Response>();
  const telemetry = Promise.withResolvers<void>();
  const warmRequests: string[] = [];
  const fallbackRequests: string[] = [];
  const firstMesh = meshPacket(7, 7, -1);
  let staleSignal: AbortSignal | undefined;
  const request: SpectateSceneFetch = async (path, init) => {
    warmRequests.push(path);
    expect(init?.mode).toBe("same-origin");
    if (path === venuePath) {
      return Response.json({
        cells: ["base", "1,1"], cellSize: 10, meshCount: 4, roadBounds: [0, 0, 0, 1, 1, 1], resourceBase,
      });
    }
    if (path === basePath) return new Response(placements(0, 1, 0, 2, 3));
    expect(init?.cache).toBe("no-store");
    if (path === mesh(0)) return new Response(firstMesh);
    if (path === mesh(1)) return heldMesh.promise;
    if (path === mesh(2)) return new Response(null, { status: 503 });
    if (path === mesh(3)) {
      staleSignal = init!.signal!;
      lastMeshStarted.resolve();
      staleSignal.addEventListener("abort", () => staleMesh.reject(staleSignal!.reason), { once: true });
      return staleMesh.promise;
    }
    if (path === material) {
      materialStarted.resolve();
      return new Response(Uint8Array.of(7));
    }
    throw new Error(`Unexpected prefetch ${path}`);
  };
  const release = preloadReplayScenery(request, "ac-evo", "track", true, style)!;
  const renderer = telemetry.promise.then(async () => {
    const warm = takeReplaySceneryPreload(request, "ac-evo", "track")!;
    const result = await warm.result;
    if ("failure" in result) throw new Error(result.failure);
    const assets = warm.takeAssets();
    const cache = createWarmSceneryRequest(assets.map(([path]) => path), async path => {
      fallbackRequests.push(path);
      return new Response(Uint8Array.of(42));
    });
    for (const [path, pending] of assets) void pending.then(data => cache.accept(path, data));
    return { cache, abort: warm.abort };
  });
  await lastMeshStarted.promise;
  // Only the textured style draws materials, so only it warms the ones warmed meshes reference.
  if (style === "textured") await materialStarted.promise;
  expect(warmRequests).toEqual([venuePath, basePath, mesh(0), mesh(1), mesh(2), mesh(3), ...style === "textured" ? [material] : []]);
  telemetry.resolve();
  const { cache, abort } = await renderer;
  release();

  const inFlight = cache.request(mesh(1));
  expect(new Uint8Array(await (await cache.request(mesh(0))).arrayBuffer())).toEqual(firstMesh);
  if (style === "textured") expect(new Uint8Array(await (await cache.request(material)).arrayBuffer())).toEqual(Uint8Array.of(7));
  expect(fallbackRequests).toEqual([]);
  heldMesh.resolve(new Response(Uint8Array.of(1)));
  expect(new Uint8Array(await (await inFlight).arrayBuffer())).toEqual(Uint8Array.of(1));
  expect(new Uint8Array(await (await cache.request(mesh(2))).arrayBuffer())).toEqual(Uint8Array.of(42));
  expect(fallbackRequests).toEqual([mesh(2)]);

  const consumer = new AbortController();
  const stale = cache.request(mesh(3), { signal: consumer.signal });
  consumer.abort();
  await expect(stale).rejects.toBe(consumer.signal.reason);
  abort.abort();
  cache.close();
  expect(staleSignal?.aborted).toBe(true);
  expect(fallbackRequests).toEqual([mesh(2)]);
});

test("asset handoff keeps only the four started requests and does not warm queued meshes", async () => {
  const resourceBase = `${evo}/resources/token`;
  const meshes = Array.from({ length: 8 }, (_, id) => `${resourceBase}/mesh/${id}`);
  const requests: string[] = [];
  const request: SpectateSceneFetch = async (path, init) => {
    if (path.startsWith(`${evo}/venue?`)) {
      return Response.json({ cells: ["base"], cellSize: 10, meshCount: 8, roadBounds: [0, 0, 0, 1, 1, 1], resourceBase });
    }
    if (path === `${resourceBase}/cell/base`) return new Response(placements(0, 1, 2, 3, 4, 5, 6, 7));
    requests.push(path);
    const { promise, reject } = Promise.withResolvers<Response>();
    const signal = init!.signal!;
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    return promise;
  };
  const release = preloadReplayScenery(request, "ac-evo", "track", true, "textured")!;
  const warm = takeReplaySceneryPreload(request, "ac-evo", "track")!;
  await warm.result;
  const assets = warm.takeAssets();
  expect(assets.map(([path]) => path)).toEqual(meshes.slice(0, 4));
  warm.abort.abort();
  expect(await Promise.all(assets.map(([, pending]) => pending))).toEqual(Array(4).fill(undefined));
  expect(requests).toEqual(meshes.slice(0, 4));
  release();
});

test("the speculative byte limit cancels an oversized response and leaves normal fetch available", async () => {
  const resourceBase = `${evo}/resources/token`;
  const mesh = `${resourceBase}/mesh/0`;
  const stopped = Promise.withResolvers<void>();
  const chunk = new Uint8Array(16 * 1024 ** 2);
  const request: SpectateSceneFetch = async path => {
    if (path.startsWith(`${evo}/venue?`)) return manifest(resourceBase);
    if (path === `${resourceBase}/cell/base`) return new Response(placements(0));
    expect(path).toBe(mesh);
    return new Response(new ReadableStream({
      pull(controller) { controller.enqueue(chunk); },
      cancel() { stopped.resolve(); },
    }));
  };
  const release = preloadReplayScenery(request, "ac-evo", "track", true, "textured")!;
  const warm = takeReplaySceneryPreload(request, "ac-evo", "track")!;
  await warm.result;
  const assets = warm.takeAssets();
  expect(assets).toHaveLength(1);
  const [path, pending] = assets[0]!;
  expect(await pending).toBeUndefined();
  await stopped.promise;
  const cache = createWarmSceneryRequest([path], async () => new Response(Uint8Array.of(42)));
  cache.accept(path, undefined);
  expect(new Uint8Array(await (await cache.request(mesh)).arrayBuffer())).toEqual(Uint8Array.of(42));
  warm.abort.abort();
  release();
});

test("releasing the last page owner cancels pending work and invalidates the warm entry", async () => {
  const signals: AbortSignal[] = [];
  const request: SpectateSceneFetch = (_, init) => {
    const signal = init!.signal!;
    signals.push(signal);
    const { promise, reject } = Promise.withResolvers<Response>();
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    return promise;
  };
  const release = preloadReplayScenery(request, "ac-evo", "track", true, "textured")!;
  release();
  const reacquired = preloadReplayScenery(request, "ac-evo", "track", true, "textured")!;
  await Promise.resolve();
  expect(signals).toHaveLength(1);
  expect(signals[0]!.aborted).toBe(false);
  reacquired();
  await Promise.resolve();
  expect(signals[0]!.aborted).toBe(true);
  expect(takeReplaySceneryPreload(request, "ac-evo", "track")).toBeUndefined();
});

test.each([{ status: 404, failure: "not-found" }, { status: 503, failure: "unavailable" }, { status: 200, failure: "error" }])(
  "an HTTP or invalid resource path failure is surfaced without a base request: %p",
  async ({ status, failure }) => {
    const requests: string[] = [];
    const request: SpectateSceneFetch = async path => {
      requests.push(path);
      return status === 200 ? manifest(`${f1}/resources/token`) : new Response(null, { status });
    };
    const release = preloadReplayScenery(request, "ac-evo", "track", true, "textured")!;
    const warm = takeReplaySceneryPreload(request, "ac-evo", "track")!;
    expect(await warm.result).toEqual({ failure });
    expect(requests).toEqual([`${evo}/venue?trackId=track`]);
    release();
  },
);

test("every installed scene, the game folder setting and the standings reader count as local-only routes", () => {
  for (const api of Object.values(sceneApis)) expect(`${api}/venue?trackId=1`).toMatch(LOCAL_ONLY_PATH);
  expect("/api/replay/game-installs/lmu").toMatch(LOCAL_ONLY_PATH);
  expect("/api/live/screen-standings/status?gameId=fm-2023").toMatch(LOCAL_ONLY_PATH);
  expect("/api/laps/48").not.toMatch(LOCAL_ONLY_PATH);
});
