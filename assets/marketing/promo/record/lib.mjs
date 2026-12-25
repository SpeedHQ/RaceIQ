import { chromium } from "@playwright/test"; import { spawn } from "node:child_process"; import { once } from "node:events";
import { mkdirSync } from "node:fs"; import { resolve } from "node:path";
export const REPO = resolve(import.meta.dirname, "../../../.."), WORK = process.env.PROMO_WORK ?? `${REPO}/tmp/promo/work`;
for (const d of ["clips80", "scout", "pv"]) mkdirSync(`${WORK}/${d}`, { recursive: true });
process.chdir(WORK);
export async function open(url, vp = { width: 1440, height: 810 }, dsf = 2) {
  const b = await chromium.launch({ args: [`--use-angle=${process.platform === "darwin" ? "metal" : process.platform === "win32" ? "d3d11" : "vulkan"}`, "--enable-gpu", "--ignore-gpu-blocklist"] });
  const ctx = await b.newContext({ viewport: vp, deviceScaleFactor: dsf, colorScheme: "dark" }); const p = await ctx.newPage(); p.setDefaultTimeout(60000);
  return { b, p, go: async (wait = 9000) => { await p.goto("http://127.0.0.1:5917" + url, { waitUntil: "commit", timeout: 90000 }); await p.waitForTimeout(wait); await prep(p); } };
}
export async function prep(p) {
  for (let i = 0; i < 3 && await p.getByRole("dialog").count(); i++) { await p.keyboard.press("Escape"); await p.waitForTimeout(500); }
  const c = p.getByRole("button", { name: "Close", exact: true }); if (await c.count()) await c.first().click({ timeout: 3000 }).catch(() => {});
  await p.addStyleTag({ content: `.tsqd-parent-container,[class*=TanStackRouterDevtools],[id*=devtools],[data-testid*=devtools],[aria-label*="TanStack Devtools"]{display:none!important}` });
}
export function encoder(out, fps = 30, inFps = 30) { const f = spawn("ffmpeg", ["-v", "error", "-y", "-f", "image2pipe", "-framerate", String(inFps), "-c:v", "mjpeg", "-i", "-", "-r", String(fps), "-c:v", "libx264", "-crf", "13", "-preset", "medium", "-g", "15", "-vf", "scale=in_range=pc:out_range=tv,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709", "-movflags", "+faststart", out], { stdio: ["pipe", "inherit", "inherit"] });
  return { add: async (x) => { if (!f.stdin.write(x)) await once(f.stdin, "drain"); }, end: async () => { f.stdin.end(); await once(f, "close"); } }; }
export const seek = (p, t) => p.locator('input[aria-label="Replay position"]').evaluate((e, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(e, v); e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))); }, String(t));
// Only these games have track scenery, read from the installed game.
export const scenery = u => /^\/(ac-evo|f125)\//.test(u) ? { "spectate-scenery": "true", "spectate-scenery-style": "wireframe" } : {};
export async function sceneryLoaded(p, u) {
  if (!Object.keys(scenery(u)).length) return;
  await p.waitForTimeout(3000);
  await p.waitForFunction(() => !/loading/i.test(document.querySelector("[data-evo-scene-status]")?.textContent ?? ""), null, { timeout: 240000 });
  console.log("scenery", await p.evaluate(() => document.querySelector("[data-evo-scene-status]")?.textContent || "ready"));
}
