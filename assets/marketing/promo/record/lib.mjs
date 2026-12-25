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

// `hold` zooms like a TV camera so that many metres stay in view. Scripted camera, added to the scene code only while filming. A key is { t, p, a, fp, fa, fov, roll }: position and aim as
// [right, up, forward] metres from the car. "w" pins that point to where the car was on the first frame, "c" rides along, "b" is bolted to the body and tilts with it, "m" is halfway between two cars.
const camApply = `;globalThis.__camApply = (rt, side) => {
  const C = self.__cam, g = rt.groups[C.side ?? 0].position, yaw = side.yaw, live = { x: g.x, y: g.y, z: g.z, yaw };
  if (rt.__camId !== C.id) { rt.__camId = C.id; rt.__anchor = live; }
  const up = rt.camera.up.clone().set(0, 1, 0).applyQuaternion(rt.groups[C.side ?? 0].quaternion);
  const at = (o, v, body) => { const s = Math.sin(o.yaw), c = Math.cos(o.yaw);
    if (body) { const f = up.clone().set(s, 0, c); f.addScaledVector(up, -f.dot(up)).normalize(); const r = f.clone().cross(up); return [0, 1, 2].map(i => [o.x, o.y, o.z][i] + r.getComponent(i) * v[0] + up.getComponent(i) * v[1] + f.getComponent(i) * v[2]); } return [o.x + s * v[2] - c * v[0], o.y + v[1], o.z + c * v[2] + s * v[0]]; };
  const K = C.keys, i = Math.max(0, Math.min(K.length - 2, K.findIndex(k => k.t > C.u) - 1 < -1 ? K.length - 2 : K.findIndex(k => k.t > C.u) - 1)), A = K[i], B = K[i + 1] ?? A;
  let f = B === A ? 0 : Math.max(0, Math.min(1, (C.u - A.t) / (B.t - A.t))); if (B.e !== "l") f = f * f * (3 - 2 * f);
  const mix = (a, b) => a + (b - a) * f, pt = (k, q, m) => at((k[m] ?? "c") === "w" ? rt.__anchor : k[m] === "m" ? middle : live, k[q], (k[m] ?? "c") === "b");
  const h = rt.groups[1].position, middle = { x: (g.x + h.x) / 2, y: (g.y + h.y) / 2, z: (g.z + h.z) / 2, yaw };
  const pos = pt(A, "p", "fp").map((v, j) => mix(v, pt(B, "p", "fp")[j])), aim = pt(A, "a", "fa").map((v, j) => mix(v, pt(B, "a", "fa")[j]));
  rt.__camSaved = [rt.camera.position.clone(), rt.camera.fov];
  rt.camera.position.set(...pos); const far = Math.hypot(...pos.map((v, j) => v - aim[j])), lens = k => k.hold ? Math.max(3, Math.min(75, 2 * Math.atan(k.hold / 2 / far) * 180 / Math.PI)) : k.fov ?? 45; rt.camera.fov = mix(lens(A), lens(B)); rt.camera.updateProjectionMatrix(); rt.camera.up.copy((A.fp === "b") ? up : up.clone().set(0, 1, 0)); rt.camera.lookAt(...aim); rt.camera.up.set(0, 1, 0); rt.camera.rotateZ(mix(A.roll ?? 0, B.roll ?? 0) * Math.PI / 180);
  rt.camera.updateMatrixWorld(); rt.dirty = true;
  self.__tape = null;
  if (C.tape && rt.groups[1].visible) {
    const [a, b] = [0, 1].map(i => { const q = rt.groups[i].position; return [q.x, q.y - rt.carLift(i), q.z]; }), d = Math.hypot(a[0] - b[0], a[2] - b[2]), dir = [(a[0] - b[0]) / d, (a[2] - b[2]) / d];
    const near = Math.sign((pos[0] - b[0]) * -dir[1] + (pos[2] - b[2]) * dir[0]), v = rt.camera.position.clone();
    const at = (m, off) => { v.set(b[0] + dir[0] * m - dir[1] * near * off, b[1] + (a[1] - b[1]) * m / d + 0.03, b[2] + dir[1] * m + dir[0] * near * off).project(rt.camera); return [(v.x + 1) / 2, (1 - v.y) / 2]; };
    self.__tape = { d, marks: [...Array(Math.floor(d) + 1).keys(), d].map(m => [...at(m, 1.75), ...at(m, m === 0 || m === d ? 3.1 : m % 5 ? 2.15 : 2.55)]) };
  }
};\n`;
export const camPatch = text => {
  const restore = /const nativeEvo = this\.evoScene\?\.roadVisible === true;/, before = /this\.camera\.updateMatrixWorld\(\);(\s*)if \(this\.dirty\)/;
  if (!restore.test(text) || !before.test(text)) throw new Error("scene code changed: camera patch no longer fits");
  return camApply + text.replace(restore, m => `if (this.__camSaved) { this.camera.position.copy(this.__camSaved[0]); this.camera.fov = this.__camSaved[1]; this.camera.updateProjectionMatrix(); this.__camSaved = null; } ${m}`)
    .replace(before, (_, gap) => `this.camera.updateMatrixWorld();${gap}if (self.__cam && headingPose) globalThis.__camApply(this, headingPose);${gap}if (this.dirty)`);
};
