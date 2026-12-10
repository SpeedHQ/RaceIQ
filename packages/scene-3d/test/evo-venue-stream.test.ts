import { expect, test } from "bun:test";
import { BufferGeometry, Group, Matrix4, Mesh, type MeshBasicMaterial, OrthographicCamera } from "three";
import { streamVenue } from "../src/rendering/evo-venue-stream";

function meshPacket(...kerbs: (boolean | "tree")[]) {
  const header = new TextEncoder().encode(JSON.stringify({
    positions: [0, 9], indices: [36, kerbs.length * 3],
    groups: kerbs.map((kerb, i) => ({ material: 0, start: i * 3, count: 3, ...kerb === "tree" ? { tree: true } : { kerb } })),
  }));
  const offset = 4 + Math.ceil(header.length / 4) * 4;
  const data = new ArrayBuffer(offset + 36 + kerbs.length * 12);
  new DataView(data).setUint32(0, header.length, true);
  new Uint8Array(data, 4, header.length).set(header);
  new Float32Array(data, offset, 9).set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const indices = new Uint32Array(data, offset + 36);
  for (let i = 0; i < kerbs.length; i++) indices.set([0, 1, 2], i * 3);
  return data;
}

function placementPacket(...meshes: number[]) {
  const data = new ArrayBuffer(meshes.length * 72);
  const view = new DataView(data);
  const matrix = new Matrix4().elements;
  for (const [i, id] of meshes.entries()) {
    const offset = i * 72;
    view.setUint32(offset, id, true);
    view.setUint32(offset + 4, 1, true);
    new Float32Array(data, offset + 8, 16).set(matrix);
  }
  return data;
}

const mesh = meshPacket(false);
const placement = placementPacket(0);

type Progress = Parameters<Parameters<typeof streamVenue>[2]["onProgress"]>[0];

type Request = { id: string; signal: AbortSignal; reply: (status?: number, body?: ArrayBuffer | Uint8Array<ArrayBuffer>) => void };

function fixture(cells: string[], root = new Group(), basePayload?: ArrayBuffer, heldAssets: string[] = [], meshBody = mesh) {
  const requests: Request[] = [];
  const assets: Request[] = [];
  const progress: Progress[] = [];
  let change = Promise.withResolvers<void>();
  function notify() {
    change.resolve();
    change = Promise.withResolvers<void>();
  }
  const stream = streamVenue(root, { cells, cellSize: 10, roadBounds: [-2000, -1, -50, 2000, 1, 50], meshCount: 5 }, {
    resourceBase: "",
    style: "wireframe",
    basePayload,
    request: (path, { signal }) => {
      const cell = path.startsWith("/cell/");
      const body = cell ? placement : path.startsWith("/mesh/") ? meshBody : undefined;
      if (!body || !signal) throw new Error(`Unexpected request: ${path}`);
      if (!cell && !heldAssets.includes(path)) return Promise.resolve(new Response(body));
      const { promise, resolve, reject } = Promise.withResolvers<Response>();
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      (cell ? requests : assets).push({ id: cell ? path.slice(6) : path, signal, reply(status = 200, data = body) {
        signal.removeEventListener("abort", abort);
        resolve(new Response(status === 200 ? data : null, { status }));
      } });
      notify();
      return promise;
    },
    invalidate: notify,
    onProgress(value) {
      progress.push(value);
      notify();
    },
  });
  return { stream, requests, assets, progress, async until(predicate: () => boolean) {
    while (!predicate()) await change.promise;
  } };
}

test("overview prioritizes the current venue-space view and drains without another update", async () => {
  const root = new Group();
  root.position.x = 100;
  root.scale.x = -1;
  const camera = new OrthographicCamera(-12, 12, 5, -5, 1, 100);
  camera.position.set(5, 0, 10);
  const cells = ["base", "0,-2", "-1,-2", "8,-2", "9,-2", "10,-2", "8,-3", "9,-3", "10,-3", "120,-2"];
  const { stream, requests, progress, until } = fixture(cells, root);
  try {
    stream.update(0, 0, true, camera);
    expect(requests.map(({ id }) => id)).toEqual(["base"]);
    requests[0]!.reply();
    await until(() => requests.length >= 4 && progress.at(-1)?.resident.includes("base") === true);
    expect(requests.map(({ id }) => id)).toEqual(["base", "8,-2", "8,-3", "9,-2"]);
    expect(progress.at(-1)).toMatchObject({ state: "loading", resident: ["base"] });

    camera.position.x = 100;
    stream.update(0, 0, true, camera);
    requests[1]!.reply();
    await until(() => requests.length >= 5);
    expect(requests[4]!.id).toBe("0,-2");

    for (let i = 2; i < cells.length; i++) {
      await until(() => requests.length > i);
      requests[i]!.reply();
    }
    await until(() => progress.at(-1)?.state === "ready");
    expect(progress.at(-1)).toMatchObject({ resident: expect.arrayContaining(cells), placements: cells.length, triangles: cells.length });
    expect(progress.filter(({ state }) => state === "ready")).toHaveLength(1);
  } finally {
    stream.dispose();
  }
});

test("first road and near detail render while base is stalled, without competing for all payload slots", async () => {
  const root = new Group();
  const cells = ["base", "0,0", "1,0", "2,0", "100,0"];
  const { stream, requests, assets, progress, until } = fixture(cells, root, placementPacket(0, 1, 3, 4), [
    "/mesh/0", "/mesh/1", "/mesh/2", "/mesh/3", "/mesh/4",
  ]);
  const asset = (id: string) => assets.find(request => request.id === id);
  try {
    stream.update(0, 0, true);
    await until(() => !!asset("/mesh/1"));
    expect(requests).toHaveLength(0);
    expect(progress.at(-1)).toMatchObject({ roadVisible: false, state: "loading", resident: [] });

    asset("/mesh/0")!.reply();
    await until(() => requests.length > 0 && !!asset("/mesh/3"));
    // A lone triangle is a black fill plus its open-boundary edge lines.
    expect(root.children[0]?.children.map(child => child.type)).toEqual(["Mesh", "LineSegments"]);
    expect(progress.at(-1)).toMatchObject({ roadVisible: true, state: "loading", resident: [], placements: 0, triangles: 0 });
    expect(requests.map(({ id }) => id)).toEqual(["0,0"]);

    requests[0]!.reply(200, placementPacket(2));
    await until(() => !!asset("/mesh/2"));
    asset("/mesh/2")!.reply(200, meshPacket(false, true, false));
    await until(() => progress.at(-1)?.resident.includes("0,0") === true);
    // Coincident faces are coplanar, so the placement is a black fill with no edge lines.
    expect(root.children[1]?.children).toHaveLength(1);
    const placed = root.children[1]!.children[0] as Mesh<BufferGeometry, MeshBasicMaterial[]>;
    expect(placed.material).toMatchObject([{ wireframe: false, transparent: false, depthWrite: true, polygonOffset: true, map: null }]);
    expect(placed.geometry.groups).toEqual([
      { start: 0, count: 3, materialIndex: 0 }, { start: 3, count: 3, materialIndex: 0 }, { start: 6, count: 3, materialIndex: 0 },
    ]);
    asset("/mesh/1")!.reply();
    await until(() => !!asset("/mesh/4"));
    expect(requests.map(({ id }) => id)).toEqual(["0,0", "1,0"]);

    asset("/mesh/3")!.reply();
    asset("/mesh/4")!.reply();
    await until(() => requests.length === 4 && progress.at(-1)?.resident.includes("base") === true);
    expect(requests.map(({ id }) => id)).toEqual(cells.slice(1));
    for (const request of requests.slice(1)) request.reply();
    await until(() => progress.at(-1)?.state === "ready");
    expect(progress.at(-1)).toMatchObject({ roadVisible: true, resident: cells, placements: 8, triangles: 10 });
  } finally {
    stream.dispose();
  }
});

test("moving during base load evicts speculative detail and a base failure cancels the replacement", async () => {
  const root = new Group();
  const { stream, requests, assets, progress, until } = fixture(
    ["base", "0,0", "1,0", "100,0", "101,0"], root, placementPacket(0, 1), ["/mesh/1"],
  );
  try {
    stream.update(0, 0, true);
    await until(() => requests.length > 0);
    stream.update(1000, 0, true);
    expect(requests.map(({ id }) => id)).toEqual(["0,0", "100,0"]);
    expect(requests[0]!.signal.aborted).toBe(true);
    assets[0]!.reply(503);
    await until(() => progress.at(-1)?.state === "error");
    expect(requests[1]!.signal.aborted).toBe(true);
    expect(root.children).toHaveLength(0);
    expect(progress.at(-1)).toMatchObject({ state: "error", roadVisible: false, resident: [], error: "Cell base failed: /mesh/1: HTTP 503" });
    stream.update(1010, 0);
    expect(requests).toHaveLength(2);
  } finally {
    stream.dispose();
  }
});

test("leaving overview cancels distant work but keeps driving cells within the retain radius", async () => {
  const { stream, requests, progress, until } = fixture(["base", "0,-2", "1,-2", "100,-2", "101,-2", "102,-2"]);
  try {
    stream.update(0, 0, true);
    requests[0]!.reply();
    await until(() => requests.length >= 4);
    expect(requests.map(({ id }) => id)).toEqual(["base", "0,-2", "1,-2", "100,-2"]);
    stream.update(0, 0);
    expect(requests[3]!.signal.aborted).toBe(true);
    requests[1]!.reply();
    requests[2]!.reply();
    await until(() => progress.at(-1)?.state === "ready");
    expect(requests).toHaveLength(4);
    expect(progress.at(-1)).toMatchObject({ resident: ["base", "0,-2", "1,-2"] });

    stream.update(350, 0);
    expect(progress.at(-1)).toMatchObject({ state: "ready", resident: ["base", "0,-2", "1,-2"] });
    stream.update(500, 0);
    expect(progress.at(-1)).toMatchObject({ state: "ready", resident: ["base"] });
    stream.update(1000, 0);
    await until(() => requests.length >= 7);
    expect(requests.slice(4).map(({ id }) => id)).toEqual(["100,-2", "101,-2", "102,-2"]);
    for (const request of requests.slice(4)) request.reply();
    await until(() => progress.at(-1)?.state === "ready");
    expect(progress.at(-1)).toMatchObject({ resident: ["base", "100,-2", "101,-2", "102,-2"] });
  } finally {
    stream.dispose();
  }
});

test("detail failures retain error state without stalling the rest of the overview", async () => {
  const cells = ["base", "0,0", "1,0", "2,0", "3,0", "4,0"];
  const { stream, requests, progress, until } = fixture(cells);
  try {
    stream.update(0, 0, true);
    requests[0]!.reply();
    await until(() => requests.length >= 4);
    requests[1]!.reply(503);
    await until(() => requests.length >= 5);
    expect(progress.at(-1)).toMatchObject({ state: "error", error: "Cell 0,0 failed: /cell/0,0: HTTP 503" });
    for (let i = 2; i < cells.length; i++) {
      await until(() => requests.length > i);
      requests[i]!.reply();
    }
    await until(() => progress.at(-1)?.resident.length === cells.length - 1);
    expect(progress.at(-1)?.state).toBe("error");
    expect(progress.some(({ state }) => state === "ready")).toBe(false);
  } finally {
    stream.dispose();
  }
});

test("base failure does not start detail requests", async () => {
  const { stream, requests, progress, until } = fixture(["base", "0,0"]);
  try {
    stream.update(0, 0, true);
    requests[0]!.reply(503);
    await until(() => progress.at(-1)?.state === "error");
    expect(requests.map(({ id }) => id)).toEqual(["base"]);
    expect(progress.at(-1)).toMatchObject({ resident: [], error: "Cell base failed: /cell/base: HTTP 503" });
  } finally {
    stream.dispose();
  }
});

test("base placements without renderable geometry never unlock detail", async () => {
  const root = new Group();
  const { stream, requests, assets, progress, until } = fixture(["base", "0,0"], root, placement, ["/mesh/0"]);
  try {
    stream.update(0, 0);
    await until(() => assets.length > 0);
    assets[0]!.reply(200, meshPacket());
    await until(() => progress.at(-1)?.state === "error");
    expect(requests).toHaveLength(0);
    expect(root.children).toHaveLength(0);
    expect(progress.at(-1)).toMatchObject({ roadVisible: false, resident: [], error: "Cell base failed: No renderable base geometry" });
  } finally {
    stream.dispose();
  }
});

test("the wireframe style leaves out tree meshes without requesting their materials", async () => {
  const root = new Group();
  const { stream, requests, progress, until } = fixture(["base", "0,0"], root, placement, [], meshPacket("tree"));
  try {
    stream.update(0, 0);
    await until(() => progress.at(-1)?.state === "error");
    expect(requests).toHaveLength(0);
    expect(root.children).toHaveLength(0);
    expect(progress.at(-1)).toMatchObject({ resident: [], error: "Cell base failed: No renderable base geometry" });
  } finally {
    stream.dispose();
  }
});

test("preloaded base placements render without another base request", async () => {
  const { stream, requests, progress, until } = fixture(["base", "0,0"], new Group(), placement);
  try {
    stream.update(0, 0, true);
    await until(() => progress.at(-1)?.resident.includes("base") === true || progress.at(-1)?.state === "error");
    expect(requests.map(({ id }) => id)).toEqual(["0,0"]);
    expect(progress.at(-1)).toMatchObject({ resident: ["base"], placements: 1, triangles: 1 });
    requests[0]!.reply();
    await until(() => progress.at(-1)?.state === "ready");
    expect(progress.at(-1)).toMatchObject({ resident: ["base", "0,0"], placements: 2, triangles: 2 });
  } finally {
    stream.dispose();
  }
});
