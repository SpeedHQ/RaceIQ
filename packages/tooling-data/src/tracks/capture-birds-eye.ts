import { chromium } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { replaceGameFile } from "@raceiq/test-support/data/replace-game-file";

const ROOT = resolve(import.meta.dirname, "../../../..");
const WIDTH = 3840;
const HEIGHT = 2160;
/** World shown around the track, so the picture still fills maps shaped differently from it. */
const MARGIN = 1.35;
const LOAD_TIMEOUT_MS = 240_000;

interface Photo { file: string; x: number; z: number; width: number; height: number }
interface View { x: number; z: number; width: number; height: number }

const { values } = parseArgs({
  options: {
    game: { type: "string" },
    track: { type: "string" },
    out: { type: "string" },
    url: { type: "string", default: "http://127.0.0.1:5173" },
  },
});
const game = values.game;
if (!game) throw new Error("Usage: bun run tracks:birds-eye --game <id> [--track <id or picture name>] [--out <raceiq-game-packs checkout>] [--url <dev client>]");
const base = values.url.replace(/\/$/, "");

function slug(trackId: string): string {
  return trackId.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function viewOf(points: readonly { x: number; z: number }[]): View {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const { x, z } of points) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  const width = Math.max(maxX - minX, (maxZ - minZ) * (WIDTH / HEIGHT)) * MARGIN;
  return { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2, width, height: width * (HEIGHT / WIDTH) };
}

const gameDir = values.out ? resolve(values.out, game) : resolve(ROOT, `packages/game-${game}/assets`);
if (!existsSync(gameDir)) throw new Error(`${gameDir} does not exist`);
const outDir = resolve(gameDir, "public/track-birds-eye", game);
const indexFile = resolve(outDir, "index.json");
const photos: Record<string, Photo> = existsSync(indexFile) ? JSON.parse(readFileSync(indexFile, "utf8")) : {};

const angle = { darwin: "metal", win32: "d3d11" }[process.platform as string] ?? "vulkan";
const browser = await chromium.launch({ args: [`--use-angle=${angle}`, "--enable-gpu", "--ignore-gpu-blocklist"] });
const failed: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 2 });
  await page.goto(base, { waitUntil: "commit" });

  const getJson = (path: string) => page.evaluate(async (url) => {
    const response = await fetch(url);
    return response.ok ? await response.json() : null;
  }, path);

  const tracks = (await getJson(`/api/tracks?gameId=${game}`)) as { id?: string; trackId?: string; ordinal?: number }[] | null;
  if (!tracks) throw new Error(`${base} did not list ${game} tracks`);
  const ids = tracks.map((track) => String(track.id ?? track.trackId ?? track.ordinal)).filter((id) => !values.track || id === values.track || slug(id) === values.track);
  if (!ids.length) throw new Error(`No ${game} track matches ${values.track}`);

  for (const trackId of ids) {
    const outline = (await getJson(`/api/track-outline/${encodeURIComponent(trackId)}?gameId=${game}&optional=1`)) as { points: { x: number; z: number }[] } | null;
    if (!outline?.points.length) {
      failed.push(`${trackId}: no outline`);
      continue;
    }
    const view = viewOf(outline.points);
    // A fresh page per track frees the last track's GPU memory.
    await page.goto(base, { waitUntil: "commit" });
    await page.setContent(`<canvas style="position:fixed;inset:0;width:${WIDTH}px;height:${HEIGHT}px"></canvas>`);
    await page.addScriptTag({
      type: "module",
      content: `
        import * as THREE from "/@id/three";
        import { openInstalledTrack } from "/@id/@raceiq/scene-3d/rendering/installed-track";
        import { venueSource } from "/@id/@raceiq/scene-3d/rendering/venue-source";
        const view = ${JSON.stringify(view)};
        const canvas = document.querySelector("canvas");
        const camera = new THREE.OrthographicCamera(-view.width / 2, view.width / 2, view.height / 2, -view.height / 2, 1, 10000);
        camera.up.set(0, 0, -1);
        camera.position.set(view.x, 5000, view.z);
        camera.lookAt(view.x, 0, view.z);
        camera.updateProjectionMatrix();
        const shot = { state: "loading", since: performance.now() };
        const track = openInstalledTrack(canvas, venueSource(${JSON.stringify(game)}, ${JSON.stringify(trackId)}), {
          camera, style: "textured", request: (path, init) => fetch(path, init), resize() {},
          onState(state) { shot.state = state; shot.since = performance.now(); },
          frame(stream) { stream.update(view.x, view.z, true, camera); },
        });
        shot.take = () => {
          track.draw();
          const flat = new OffscreenCanvas(${WIDTH}, ${HEIGHT});
          const context = flat.getContext("2d");
          context.filter = "grayscale(1)";
          context.imageSmoothingQuality = "high";
          context.drawImage(canvas, 0, 0, flat.width, flat.height);
          return flat.convertToBlob({ type: "image/webp", quality: 0.65 }).then((blob) => new Promise((done) => {
            const reader = new FileReader();
            reader.onload = () => done(reader.result.split(",")[1]);
            reader.readAsDataURL(blob);
          }));
        };
        window.shot = shot;`,
    });
    try {
      await page.waitForFunction(() => {
        const { shot } = window as unknown as { shot?: { state: string; since: number } };
        return shot && shot.state !== "loading" && performance.now() - shot.since > 2500;
      }, undefined, { timeout: LOAD_TIMEOUT_MS });
      const image = await page.evaluate(() => {
        const { shot } = window as unknown as { shot: { state: string; take: () => Promise<string> } };
        return shot.state === "ready" ? shot.take() : null;
      });
      if (!image) throw new Error("not found in the installed game");
      const file = `${slug(trackId)}.webp`;
      const bytes = Buffer.from(image, "base64");
      replaceGameFile(resolve(outDir, file), bytes);
      const round = (value: number) => Math.round(value * 10) / 10;
      photos[trackId] = { file, x: round(view.x), z: round(view.z), width: round(view.width), height: round(view.height) };
      console.log(`${trackId}: ${Math.round(bytes.length / 1024)} KB`);
    } catch (error) {
      failed.push(`${trackId}: ${error instanceof Error ? error.message.split("\n")[0] : error}`);
    }
  }
} finally {
  await browser.close();
}

const sorted = Object.fromEntries(Object.entries(photos).sort(([a], [b]) => a.localeCompare(b)));
if (Object.keys(sorted).length > 0) replaceGameFile(indexFile, `${JSON.stringify(sorted, null, 2)}\n`);
if (failed.length) {
  console.error(`Not captured:\n${failed.join("\n")}`);
  process.exitCode = 1;
}
