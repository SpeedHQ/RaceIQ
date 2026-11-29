import { expect, test } from "bun:test";
import { Group, Matrix4, OrthographicCamera } from "three";
import { streamVenue } from "../src/rendering/evo-venue-stream";

const header = new TextEncoder().encode(JSON.stringify({
  positions: [0, 9], indices: [36, 3], groups: [{ material: 0, start: 0, count: 3 }],
}));
const meshOffset = 4 + Math.ceil(header.length / 4) * 4;
const mesh = new ArrayBuffer(meshOffset + 48);
new DataView(mesh).setUint32(0, header.length, true);
new Uint8Array(mesh, 4, header.length).set(header);
new Float32Array(mesh, meshOffset, 9).set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
new Uint32Array(mesh, meshOffset + 36, 3).set([0, 1, 2]);
const placement = new ArrayBuffer(72);
new DataView(placement).setUint32(4, 1, true);
new Float32Array(placement, 8).set(new Matrix4().elements);

type Progress = Parameters<Parameters<typeof streamVenue>[2]["onProgress"]>[0];

function fixture(cells: string[], root = new Group()) {
  const requests: { id: string; signal: AbortSignal; reply: (status?: number) => void }[] = [];
  const progress: Progress[] = [];
  let change = Promise.withResolvers<void>();
  function notify() {
    change.resolve();
    change = Promise.withResolvers<void>();
  }
  const stream = streamVenue(root, { cells, cellSize: 10, roadBounds: [-2000, -1, -50, 2000, 1, 50], meshCount: 1 }, {
    resourceBase: "",
    request: (path, { signal }) => {
      if (path === "/mesh/0") return Promise.resolve(new Response(mesh));
      if (path === "/material/0") {
        return Promise.resolve(new Response(Uint8Array.of(2, 0, 0, 0, 123, 125, 0, 0)));
      }
      if (!path.startsWith("/cell/") || !signal) throw new Error(`Unexpected request: ${path}`);
      const { promise, resolve, reject } = Promise.withResolvers<Response>();
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      requests.push({ id: path.slice(6), signal, reply(status = 200) {
        signal.removeEventListener("abort", abort);
        resolve(new Response(status === 200 ? placement : null, { status }));
      } });
      notify();
      return promise;
    },
    invalidate: () => {},
    onProgress(value) {
      progress.push(value);
      notify();
    },
  });
  return { stream, requests, progress, async until(predicate: () => boolean) {
    while (!predicate()) await change.promise;
  } };
}

test("overview gates details on base, prioritizes the current venue-space view, and drains without another update", async () => {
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
