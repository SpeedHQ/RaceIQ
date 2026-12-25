import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
const ROOT = resolve(import.meta.dirname, "../../../.."), THREE = `${ROOT}/node_modules/.bun/three@0.187.0/node_modules/three`;
// Needs the meshes evo-car.mjs unpacks.
const WORK = process.env.PROMO_WORK ?? `${ROOT}/tmp/promo/work`, mode = process.argv[2];
const b = await chromium.launch({ args: [`--use-angle=${process.platform === "darwin" ? "metal" : "d3d11"}`, "--enable-gpu", "--ignore-gpu-blocklist"] });
const p = await b.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 5 / 3 });
p.on("console", m => console.log(m.text())); p.on("pageerror", e => console.log("ERR", e.message));
await p.route("http://car/**", r => { const u = new URL(r.request().url()).pathname; if (u === "/") return r.fulfill({ contentType: "text/html", body: `<body style="margin:0;background:#050607"><script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script><script type="module" src="/page.js"></script>` });
  const f = u === "/page.js" ? `${import.meta.dirname}/setup-car-page.js` : u.startsWith("/car/") ? WORK + u : THREE + u.slice(6);
  return r.fulfill({ contentType: u.startsWith("/car/") ? "application/octet-stream" : "text/javascript", body: readFileSync(f) }); });
await p.goto("http://car/"); await p.waitForFunction(() => window.ready, null, { timeout: 120000 });
// Clip, scene, seconds of the drawing's clock per second of film, length. Redline's beat is faster, so it gets its own takes.
const takes = [["setup-bar", "bar", 0.75, 4.08], ["setup-wing", "wing", 0.375, 4.08]].flatMap(([id, ...r]) => [[id, ...r, 1], [`${id}-rl`, ...r, 0.4807 / 0.51]]);
if (mode === "preview") {
  mkdirSync(`${WORK}/scout`, { recursive: true });
  for (const [id, name, pace] of takes.filter(t => t[4] === 1)) for (let k = 0; k < 6; k++) { await p.evaluate(([n, t]) => window.draw(n, t), [name, (0.15 + k * 0.74) * pace]); await p.screenshot({ path: `${WORK}/scout/${id}-${k}.png` }); }
} else for (const [id, name, pace, seconds, ratio] of takes) {
  mkdirSync(`${WORK}/clips80`, { recursive: true });
  const f = spawn("ffmpeg", ["-v", "error", "-y", "-f", "image2pipe", "-framerate", "30", "-c:v", "mjpeg", "-i", "-", "-vf", "scale=3200:1800:in_range=pc:out_range=tv,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709", "-c:v", "libx264", "-crf", "14", "-preset", "medium", "-g", "15", "-movflags", "+faststart", `${WORK}/clips80/${id}.mp4`], { stdio: ["pipe", "inherit", "inherit"] });
  const frames = Math.ceil(seconds * ratio * 30) + 4;
  for (let i = 0; i < frames; i++) { await p.evaluate(([n, t]) => window.draw(n, t), [name, i / 30 * pace / ratio]); if (!f.stdin.write(await p.screenshot({ type: "jpeg", quality: 96 }))) await once(f.stdin, "drain"); }
  f.stdin.end(); await once(f, "close"); console.log(id, frames);
}
await b.close();
