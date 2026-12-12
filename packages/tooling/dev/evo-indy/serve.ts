import { resolve } from "node:path";
import { archiveDecoder, createEvoSceneResources, sceneError, sceneHeaders as headers, indexVenue, openEvoSceneArchive } from "@raceiq/lap-replay/dev/evo-scene";
import { latestIndyRecording } from "./recording";

// This opt-in developer server never mounts the install or exposes arbitrary archive paths.
const [archivePath] = process.argv.slice(2);
if (!archivePath || process.argv.length !== 3) throw new Error("Usage: bun packages/tooling/dev/evo-indy/serve.ts <content.kspkg>");
const archive = openEvoSceneArchive(resolve(archivePath));
const venue = indexVenue(archive.readIndex ?? archive.read);
const resources = createEvoSceneResources(venue, archiveDecoder(archive));
const recording = latestIndyRecording();
const directory = JSON.stringify({
  ...resources.directory,
  start: recording && Array.from(recording.samples.subarray(1, 4)),
});
const build = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../../../../apps/client/src/dev/evo-indy.ts")], target: "browser", minify: true });
if (!build.success) throw new AggregateError(build.logs, "Scene client build failed");
const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>RaceIQ · Brands Hatch Indy</title>
<style>*{box-sizing:border-box}body{margin:0;height:100dvh;display:flex;flex-direction:column;background:#202930;color:#eef4f8;font:16px system-ui}header{padding:12px 18px;background:#182027}h1{font-size:20px;margin:0}p{font:14px system-ui;margin:4px 0 0}main{flex:1;min-height:0}</style>
<header><h1>RaceIQ · Brands Hatch Indy</h1><p id="status" role="status">Loading the Indy circuit…</p><p id="replay" aria-label="Recorded position replay"></p><span id="fps" aria-label="Rendering frame rate"></span></header><main aria-label="Original EVO track geometry"></main><script type="module" src="/scene.js"></script></html>`;
const port = Number(process.env.PORT ?? 4398);
const server = Bun.serve({ hostname: "127.0.0.1", port, fetch(req) {
  if (req.headers.get("host") !== `127.0.0.1:${port}` || req.method !== "GET") return new Response(null, { status: 403 });
  const { pathname: path } = new URL(req.url);
  if (path === "/") return new Response(html, { headers: { ...headers, "Content-Type": "text/html;charset=utf-8" } });
  if (path === "/scene.js") return new Response(build.outputs[0], { headers: { ...headers, "Content-Type": "text/javascript" } });
  if (path === "/venue") return new Response(directory, { headers: { ...headers, "Content-Type": "application/json" } });
  const resource = /^\/(cell|mesh|material)\/([^/]+)$/.exec(path);
  if (resource) {
    try {
      return resources.resource(resource[1]!, decodeURIComponent(resource[2]!));
    } catch {
      return sceneError(400, "Invalid EVO scene resource");
    }
  }
  if (path === "/recording") return recording
    ? new Response(recording.samples, { headers: { ...headers, "Content-Type": "application/octet-stream", "X-Capture": encodeURIComponent(recording.name) } })
    : new Response(null, { status: 204, headers });
  return new Response(null, { status: 404 });
} });
process.once("exit", () => archive.close());
console.log(`RaceIQ Indy: ${server.url} (${venue.placements} placements, ${venue.cells.size} cells, ${venue.paths.length} indexed meshes)`);
