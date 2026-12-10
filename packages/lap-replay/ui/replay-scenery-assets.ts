import type { SpectateSceneFetch } from "./spectate-scene-worker-protocol";

const maxConcurrentAssets = 4;
const maxMeshes = 32;
const maxMaterials = 32;
const maxBytes = 32 * 1024 ** 2;
const maxChunks = 4096;
const decoder = new TextDecoder();

type WarmAsset = Promise<ArrayBuffer | undefined>;

export interface ReplaySceneryWarmup {
  start(base: ArrayBuffer, resourceUrl: string, meshCount: number): void;
  take(): [string, WarmAsset][];
}

export interface WarmSceneryRequest {
  request: SpectateSceneFetch;
  accept(path: string, data: ArrayBuffer | undefined): void;
  close(): void;
}

function baseMeshIds(base: ArrayBuffer, meshCount: number) {
  const view = new DataView(base);
  const ids = new Set<number>();
  for (let offset = 0; offset < view.byteLength && ids.size < maxMeshes;) {
    if (view.byteLength - offset < 8) break;
    const id = view.getUint32(offset, true);
    const count = view.getUint32(offset + 4, true);
    const next = offset + 8 + count * 64;
    if (id >= meshCount || count === 0 || next > view.byteLength) break;
    ids.add(id);
    offset = next;
  }
  return [...ids];
}

/** `materials` also warms the materials that warmed meshes reference; only the textured style draws them. */
export function createReplaySceneryWarmup(request: SpectateSceneFetch, signal: AbortSignal, materials: boolean): ReplaySceneryWarmup {
  const started = new Map<string, WarmAsset>();
  let meshes: number[] = [];
  const queuedMaterials = new Set<number>();
  const materialQueue: number[] = [];
  let resourceBase = "";
  let active = 0;
  let bytes = 0;
  let handedOff = false;

  async function readAsset(path: string): Promise<ArrayBuffer | undefined> {
    const response = await request(path, { mode: "same-origin", cache: "no-store", signal });
    if (!response.ok || !response.body) {
      void response.body?.cancel().catch(() => {});
      return;
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    let complete = false;
    try {
      while (true) {
        signal.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) break;
        if (chunks.length === maxChunks || value.byteLength > maxBytes - bytes) return;
        bytes += value.byteLength;
        size += value.byteLength;
        chunks.push(value);
      }
      signal.throwIfAborted();
      if (size === 0) return;
      const first = chunks[0]!;
      if (chunks.length === 1 && first.buffer instanceof ArrayBuffer && first.buffer.byteLength === size) {
        complete = true;
        return first.buffer;
      }
      const data = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        data.set(chunk, offset);
        offset += chunk.byteLength;
      }
      complete = true;
      return data.buffer;
    } finally {
      if (!complete) {
        bytes -= size;
        void reader.cancel().catch(() => {});
      }
      reader.releaseLock();
    }
  }

  function queueMaterials(data: ArrayBuffer) {
    if (handedOff || signal.aborted || queuedMaterials.size >= maxMaterials || data.byteLength < 4) return;
    const size = new DataView(data).getUint32(0, true);
    // Inspect only the mesh header, never geometry or texture bytes.
    if (size > 1024 ** 2 || 4 + Math.ceil(size / 4) * 4 > data.byteLength) return;
    let groups: unknown;
    try {
      groups = JSON.parse(decoder.decode(new Uint8Array(data, 4, size)))?.groups;
    } catch {
      return;
    }
    if (!Array.isArray(groups)) return;
    for (const group of groups) {
      const id = group?.material;
      if (!Number.isSafeInteger(id) || id < 0 || queuedMaterials.has(id)) continue;
      queuedMaterials.add(id);
      materialQueue.push(id);
      if (queuedMaterials.size === maxMaterials) break;
    }
  }

  function pump() {
    while (!handedOff && !signal.aborted && active < maxConcurrentAssets && bytes < maxBytes) {
      const material = materialQueue.shift();
      const mesh = material === undefined ? meshes.shift() : undefined;
      if (material === undefined && mesh === undefined) return;
      const path = `${resourceBase}/${material === undefined ? `mesh/${mesh}` : `material/${material}`}`;
      active++;
      started.set(path, readAsset(path).then(data => {
        if (data && materials && mesh !== undefined) queueMaterials(data);
        return data;
      }, () => undefined).finally(() => {
        active--;
        pump();
      }));
    }
  }

  signal.addEventListener("abort", () => { started.clear(); }, { once: true });
  return {
    start(base, resourceUrl, meshCount) {
      if (signal.aborted) return;
      resourceBase = resourceUrl;
      meshes = baseMeshIds(base, meshCount);
      pump();
    },
    take() {
      // Renderer owns new requests. Reuse only requests that speculation already started.
      handedOff = true;
      meshes.length = materialQueue.length = 0;
      const assets = [...started];
      started.clear();
      return assets;
    },
  };
}

export function createWarmSceneryRequest(paths: readonly string[], fallback: SpectateSceneFetch): WarmSceneryRequest {
  const assets = new Map(paths.map(path => [path, Promise.withResolvers<ArrayBuffer | undefined>()]));
  const request: SpectateSceneFetch = async (path, init) => {
    const asset = assets.get(path);
    if (asset) {
      const signal = init?.signal;
      signal?.throwIfAborted();
      const cancelled = signal && Promise.withResolvers<never>();
      const abort = () => cancelled?.reject(signal?.reason);
      signal?.addEventListener("abort", abort, { once: true });
      let data: ArrayBuffer | undefined;
      try {
        data = await (cancelled ? Promise.race([asset.promise, cancelled.promise]) : asset.promise);
        signal?.throwIfAborted();
      } finally {
        signal?.removeEventListener("abort", abort);
      }
      if (assets.get(path) === asset) {
        assets.delete(path);
        if (data) {
          // Venue payload loading uses only status and arrayBuffer; avoid copying transferred bytes.
          const response = new Response();
          response.arrayBuffer = () => Promise.resolve(data);
          return response;
        }
      }
    }
    return fallback(path, init);
  };
  return {
    request,
    accept(path: string, data: ArrayBuffer | undefined) { assets.get(path)?.resolve(data); },
    close() {
      for (const asset of assets.values()) asset.resolve(undefined);
      assets.clear();
    },
  };
}
