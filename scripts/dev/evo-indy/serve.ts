import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { indexVenue } from "./world";
import { decodeMesh } from "./mesh";
import { decodeMaterial } from "./texture";
import { latestIndyRecording } from "./recording";

// This opt-in developer server never mounts the install or exposes arbitrary archive paths.
const [archive, reader] = process.argv.slice(2);
if (!archive || !reader) throw new Error("Usage: bun scripts/dev/evo-indy/serve.ts <content.kspkg> <SpeedHQ kspkg.ts>");
// Reader location belongs to the developer's separate extraction checkout.
const { Kspkg } = await import(pathToFileURL(resolve(reader)).href);
const pkg = Kspkg.open(resolve(archive));
function archivePath(path: string) {
  const key = path.replaceAll("/", "\\").replace(/^\\+/, "");
  return /^(?:content|editor)\\/i.test(key) ? key : `content\\${key}`;
}
const read = (path: string): Buffer => pkg.readFile(archivePath(path));
const exists = (path: string): boolean => Boolean(pkg.find(archivePath(path)));
const venue = indexVenue(read);
const materialIds = new Map<string, number>();
const materials: string[] = [];
type Span = readonly [number, number];

// Asset-local offsets let the browser discard one resource without retaining unrelated buffers.
function packet(build: (append: (array: Float32Array | Uint32Array | Uint8Array) => Span) => unknown) {
  const parts: BlobPart[] = [];
  let size = 0;
  const meta = build(array => {
    const padding = (4 - size % 4) % 4;
    if (padding) { parts.push(new Uint8Array(padding)); size += padding; }
    const offset = size;
    parts.push(new Uint8Array(array.buffer as ArrayBuffer, array.byteOffset, array.byteLength));
    size += array.byteLength;
    return [offset, array.length];
  });
  const header = new TextEncoder().encode(JSON.stringify(meta));
  const prefix = new Uint8Array(4 + Math.ceil(header.length / 4) * 4);
  new DataView(prefix.buffer).setUint32(0, header.length, true);
  prefix.set(header, 4);
  return new Blob([prefix, ...parts], { type: "application/octet-stream" });
}
function meshPacket(path: string) {
  const mesh = decodeMesh(read(path));
  return packet(append => ({
    path, positions: append(mesh.positions), normals: mesh.normals ? append(mesh.normals) : null,
    uvs: append(mesh.uvs), indices: append(mesh.indices),
    uvChannels: mesh.uvChannels.slice(1).map(uv => uv ? append(uv) : null),
    groups: mesh.groups.map(({ start, count, material }) => {
      const key = archivePath(material).toLowerCase();
      let id = materialIds.get(key);
      if (id === undefined) { id = materials.length; materials.push(material); materialIds.set(key, id); }
      return { start, count, material: id, materialPath: material };
    }),
  }));
}
function materialPacket(path: string) {
  const { surface, ...state } = decodeMaterial(read, path, exists);
  return packet(append => {
    const pack = (map: NonNullable<typeof surface>["color"]) => {
      if (!map) return;
      const { rgba, ...description } = map;
      return { ...description, bytes: append(rgba) };
    };
    return { ...state, tint: surface?.tint, color: pack(surface?.color), opacity: pack(surface?.opacity) };
  });
}
const recording = latestIndyRecording();
const directory = JSON.stringify({
  cellSize: venue.cellSize, cells: [...venue.cells.keys()], meshCount: venue.paths.length,
  placements: venue.placements, roadBounds: venue.roadBounds,
  start: recording && Array.from(recording.samples.subarray(1, 4)),
});
const build = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../../../client/src/dev/evo-indy.ts")], target: "browser", minify: true });
if (!build.success) throw new AggregateError(build.logs, "Scene client build failed");
const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>RaceIQ · Brands Hatch Indy</title>
<style>*{box-sizing:border-box}body{margin:0;height:100dvh;display:flex;flex-direction:column;background:#202930;color:#eef4f8;font:16px system-ui}header{padding:12px 18px;background:#182027}h1{font-size:20px;margin:0}p{font:14px system-ui;margin:4px 0 0}main{flex:1;min-height:0}</style>
<header><h1>RaceIQ · Brands Hatch Indy</h1><p id="status" role="status">Loading the Indy circuit…</p><p id="replay" aria-label="Recorded position replay"></p><span id="fps" aria-label="Rendering frame rate"></span></header><main aria-label="Original EVO track geometry"></main><script type="module" src="/scene.js"></script></html>`;
const port = Number(process.env.PORT ?? 4398);
const server = Bun.serve({ hostname: "127.0.0.1", port, fetch(req) {
  if (req.headers.get("host") !== `127.0.0.1:${port}` || req.method !== "GET") return new Response(null, { status: 403 });
  const { pathname: path } = new URL(req.url);
  const headers = { "Cache-Control": "no-store", "Cross-Origin-Resource-Policy": "same-origin", "X-Content-Type-Options": "nosniff" };
  if (path === "/") return new Response(html, { headers: { ...headers, "Content-Type": "text/html;charset=utf-8" } });
  if (path === "/scene.js") return new Response(build.outputs[0], { headers: { ...headers, "Content-Type": "text/javascript" } });
  if (path === "/venue") return new Response(directory, { headers: { ...headers, "Content-Type": "application/json" } });
  if (path.startsWith("/cell/")) {
    const cell = venue.cells.get(path.slice(6));
    if (cell) return new Response(new Uint8Array(cell.buffer as ArrayBuffer, cell.byteOffset, cell.byteLength), { headers: { ...headers, "Content-Type": "application/octet-stream" } });
  }
  const resource = /^\/(mesh|material)\/(0|[1-9]\d*)$/.exec(path);
  if (resource) {
    const mesh = resource[1] === "mesh", id = Number(resource[2]);
    const entry = mesh ? venue.paths[id] : materials[id];
    if (entry) {
      const body = mesh ? meshPacket(entry) : materialPacket(entry);
      return new Response(body, { headers });
    }
  }
  if (path === "/recording") return recording
    ? new Response(recording.samples, { headers: { ...headers, "Content-Type": "application/octet-stream", "X-Capture": encodeURIComponent(recording.name) } })
    : new Response(null, { status: 204, headers });
  return new Response(null, { status: 404 });
} });
process.once("exit", () => pkg.close());
console.log(`RaceIQ Indy: ${server.url} (${venue.placements} placements, ${venue.cells.size} cells, ${venue.paths.length} indexed meshes)`);
