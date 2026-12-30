import { chromium } from "@playwright/test"; import { spawn } from "node:child_process"; import { once } from "node:events";
import { mkdirSync } from "node:fs"; import { resolve } from "node:path";
import { stage } from "./stage.mjs";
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
  await p.addStyleTag({ content: `.tsqd-parent-container,[class*=TanStackRouterDevtools],[id*=devtools],[data-testid*=devtools],[aria-label*="TanStack Devtools"],[data-spectate-inputs]{display:none!important}` });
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
  const C = self.__cam, g = rt.groups[C.side ?? 0].position, fresh = rt.__camId !== C.id;
  const turn = fresh ? 0 : Math.atan2(Math.sin(side.yaw - rt.__yaw), Math.cos(side.yaw - rt.__yaw)), blend = 1 - Math.exp(-Math.max(0, C.u - (rt.__camU ?? 0)) * (C.span ?? 3) / 0.18);
  const yaw = (rt.__yaw = fresh ? side.yaw : rt.__yaw + turn * blend) + (C.turn ?? 0), live = { x: g.x, y: g.y, z: g.z, yaw }; rt.__camU = C.u;
  if (fresh) { rt.__camId = C.id; rt.__anchor = live; }
  const up = rt.camera.up.clone().set(0, 1, 0).applyQuaternion(rt.groups[C.side ?? 0].quaternion);
  const at = (o, v, body) => { const s = Math.sin(o.yaw), c = Math.cos(o.yaw);
    if (body) { const f = up.clone().set(s, 0, c); f.addScaledVector(up, -f.dot(up)).normalize(); const r = f.clone().cross(up); return [0, 1, 2].map(i => [o.x, o.y, o.z][i] + r.getComponent(i) * v[0] + up.getComponent(i) * v[1] + f.getComponent(i) * v[2]); } return [o.x + s * v[2] - c * v[0], o.y + v[1], o.z + c * v[2] + s * v[0]]; };
  const K = C.keys, h = rt.groups[1].position, middle = { x: (g.x + h.x) / 2, y: (g.y + h.y) / 2, z: (g.z + h.z) / 2, yaw };
  // "to" slides the aim from the car ([x, y, z, share]) to a fixed spot; "+" is a camera offset from the aim along the fixed world axes.
  const pt = (k, q, m) => k[m] === "to" ? [g.x, g.y + 0.7, g.z].map((v, j) => v + (k[q][j] - v) * k[q][3] + (k[q][4 + j] ?? 0)) : at((k[m] ?? "c") === "w" ? rt.__anchor : k[m] === "m" ? middle : live, k[q], (k[m] ?? "c") === "b");
  const curve = y => {
    if (K.length < 2) return y[0];
    const w = K.slice(1).map((k, i) => k.t - K[i].t), d = w.map((q, i) => (y[i + 1] - y[i]) / q), m = K.map((_, i) => i === 0 ? d[0] : i === K.length - 1 ? d.at(-1) : d[i - 1] * d[i] <= 0 ? 0 : 3 * (w[i - 1] + w[i]) / ((2 * w[i] + w[i - 1]) / d[i - 1] + (w[i] + 2 * w[i - 1]) / d[i]));
    let i = K.findIndex(k => k.t > C.u) - 1; if (i < 0) i = K.length - 2;
    const u = Math.max(0, Math.min(1, (C.u - K[i].t) / w[i])), v = u * u, c = v * u;
    return (2 * c - 3 * v + 1) * y[i] + (c - 2 * v + u) * w[i] * m[i] + (3 * v - 2 * c) * y[i + 1] + (c - v) * w[i] * m[i + 1];
  };
  const aims = K.map(k => pt(k, "a", "fa")), offs = K.map((k, n) => k.fp === "+" ? k.p : pt(k, "p", "fp").map((v, j) => v - aims[n][j])), size = offs.map(o => Math.hypot(...o));
  const aim = [0, 1, 2].map(j => curve(aims.map(a => a[j]))), way3 = [0, 1, 2].map(j => curve(offs.map((o, n) => o[j] / size[n]))), reach = Math.exp(curve(size.map(Math.log))) / Math.hypot(...way3), pos = aim.map((v, j) => v + way3[j] * reach);
  rt.__reach = reach;
  rt.__camSaved = [rt.camera.position.clone(), rt.camera.fov];
  rt.camera.position.set(...pos); const far = Math.hypot(...pos.map((v, j) => v - aim[j])), lens = k => k.hold ? Math.max(3, Math.min(75, 2 * Math.atan(k.hold / 2 / far) * 180 / Math.PI)) : k.fov ?? 45; rt.camera.fov = curve(K.map(lens)); rt.camera.updateProjectionMatrix(); rt.camera.up.copy((K[0].fp === "b") ? up : up.clone().set(0, 1, 0)); rt.camera.lookAt(...aim); rt.camera.up.set(0, 1, 0); rt.camera.rotateZ(curve(K.map(k => k.roll ?? 0)) * Math.PI / 180);
  rt.camera.updateMatrixWorld(); rt.dirty = true;
  if (C.fx) globalThis.__stage(rt, C);
  if (K.some(k => k.scenery !== undefined)) {
    // Building outlines are the fainter of the two line materials; track and kerb edges go on their own key.
    const left = curve(K.map(k => k.scenery ?? 1)), edges = curve(K.map(k => k.edges ?? 1));
    rt.evoSceneRoot.traverse(o => { const m = o.material; if (!m || Array.isArray(m)) return;
      if (!m.isLineBasicMaterial) { o.visible = left > 0.01; return; }
      m.userData.full ??= m.opacity; const keep = m.userData.full < 0.7 ? left : edges; m.transparent = true; m.opacity = m.userData.full * keep; o.visible = keep > 0.01; });
    self.__edges = edges;
  }
  self.__tape = null;
  if (C.tape && rt.groups[1].visible) {
    const cars = [0, 1].map(i => { const q = rt.groups[i].position; return { x: q.x, y: q.y - rt.carLift(i), z: q.z }; }), v = rt.camera.position.clone();
    const runs = rt.visibleTrackGeometry?.centerRuns?.length ? rt.visibleTrackGeometry.centerRuns : rt.centerLineRuns, line = [...(runs[0] ?? [])];
    if (line.length < 2) throw new Error("this track has no centre line");
    const along = [0]; for (let i = 1; i < line.length; i++) along.push(along[i - 1] + Math.hypot(line[i].x - line[i - 1].x, line[i].z - line[i - 1].z));
    const foot = q => { let best = [Infinity]; for (let i = 1; i < line.length; i++) { const p = line[i - 1], dx = line[i].x - p.x, dz = line[i].z - p.z, n = dx * dx + dz * dz || 1e-9, k = Math.max(0, Math.min(1, ((q.x - p.x) * dx + (q.z - p.z) * dz) / n)), e = Math.hypot(p.x + dx * k - q.x, p.z + dz * k - q.z); if (e < best[0]) best = [e, along[i - 1] + Math.sqrt(n) * k, ((q.x - p.x) * dz - (q.z - p.z) * dx) / Math.sqrt(n)]; } return { s: best[1], off: best[2] }; };
    const [a, b] = cars.map(foot), way = Math.sign(a.s - b.s) || 1, d = Math.abs(a.s - b.s);
    const screen = (x, y, z) => { v.set(x, y, z).project(rt.camera); return [(v.x + 1) / 2, (1 - v.y) / 2]; };
    const at = (s, off = 0) => { let i = along.findIndex(q => q >= s); if (i < 1) i = 1; const p = line[i - 1], q = line[i], n = along[i] - along[i - 1] || 1e-9, k = (s - along[i - 1]) / n, dx = (q.x - p.x) / n, dz = (q.z - p.z) / n, h = Math.max(0, Math.min(1, (s - b.s) / ((a.s - b.s) || 1))); return screen(p.x + (q.x - p.x) * k + dz * off, cars[1].y + (cars[0].y - cars[1].y) * h + 0.04, p.z + (q.z - p.z) * k - dx * off); };
    const marks = [...Array(Math.floor(d) + 1).keys(), d];
    self.__tape = { d, tape: marks.map(m => at(b.s + way * m)), ticks: marks.slice(1, -1).map(m => { const w = m % 5 ? 0.35 : 0.8; return [...at(b.s + way * m, -w), ...at(b.s + way * m, w)]; }),
      gates: [a, b].map(c => { const l = c.off - 1.15, r = c.off + 1.15; const lo = Math.min(-1.6, l), hi = Math.max(1.6, r); return [[lo, Math.max(lo, l)], [Math.min(hi, r), hi]].map(([p, q]) => [...at(c.s, p), ...at(c.s, q)]); }),
      tags: cars.map(q => screen(q.x, q.y + 1.75, q.z)) };
  }
};\n`;
// Swaps the app's own pedal walls for the joined laps from chain.mjs, drawn at one end and wiped from the other.
const lapWalls = `;globalThis.__lapRuns = (rt, lift, gap, own) => {
  self.__rt = rt; const edges = self.__edges ?? 1;
  if (edges < 1) for (const pool of [rt.edgePool, rt.centerLinePool]) { pool.material.opacity *= edges; pool.group.visible &&= edges > 0.01; }
  if (edges < 1) rt.gatePool.group.visible = false;
  const C = self.__chain; if (!C || !self.__cam || self.__cam.u < C.from) return own;
  const S = rt.__chain ??= C.runs.map(r => r.pts.map(q => ({ bx: q[0], by: q[1], bz: q[2], nx: q[3], nz: q[4], lift: q[5], f: q[6], side: r.side, color: r.color, x: 0, y: 0, z: 0, baseX: 0, baseY: 0, baseZ: 0 })));
  const at = self.__cam.u * (C.ribbon.length - 1), n = Math.min(C.ribbon.length - 2, Math.floor(at)), [head, tail] = [0, 1].map(k => C.ribbon[n][k] + (C.ribbon[n + 1][k] - C.ribbon[n][k]) * (at - n)), out = [];
  for (const run of S) { const part = []; for (const q of run) { if (q.f > head) break; if (q.f < tail) continue; q.x = q.baseX = q.bx + q.nx * q.side * gap; q.z = q.baseZ = q.bz + q.nz * q.side * gap; q.baseY = q.by; q.y = q.by + q.lift * lift; part.push(q); } if (part.length > 1) out.push(part); }
  return [out, own[1]];
};
globalThis.__dumpLap = () => { const rt = self.__rt, at = new Map(), path = rt.lineRuns[0].flat(); path.forEach((q, i) => at.set(q.baseX + "," + q.baseZ, i));
  const car = rt.groups[0].position; return { car: [car.x, car.y, car.z], path: path.map(q => [q.baseX, q.baseY, q.baseZ].map(v => +v.toFixed(2))), runs: rt.channelLineRuns[0].map(run => { let f = 0; return { side: run[0].side, color: "#" + run[0].color.getHexString(), pts: run.map(q => { f = Math.max(f, (at.get(q.baseX + "," + q.baseZ) ?? f * path.length) / path.length); return [q.baseX, q.baseY, q.baseZ, q.nx, q.nz, q.lift, f].map(v => +v.toFixed(4)); }) }; }) }; };\n`;
export const camPatch = text => {
  // Newer scene code splits the frame into methods; the joined-laps walls are only drawn by the older code.
  const measure = /view\.nativeEvo = this\.venueRoadVisible;/, draw = /if \(this\.dirty && !this\.renderFrame\(/, reachOf = /(INPUT_LIFT_PER_CAMERA_METRE \* )this\.sphericalScratch\.radius/;
  if (measure.test(text) && draw.test(text) && reachOf.test(text)) return stage + camApply + text
    .replace(measure, m => `if (this.__camSaved) { this.camera.position.copy(this.__camSaved[0]); this.camera.fov = this.__camSaved[1]; this.camera.updateProjectionMatrix(); this.__camSaved = null; } ${m}`)
    .replace(reachOf, "$1(self.__cam && this.__reach || this.sphericalScratch.radius)")
    .replace(draw, m => `if (self.__cam && (first ?? second)) globalThis.__camApply(this, first ?? second);\n    ${m}`);
  const restore = /const nativeEvo = this\.evoScene\?\.roadVisible === true;/, lift = /(INPUT_LIFT_PER_CAMERA_METRE \* )this\.sphericalScratch\.radius/, before = /this\.camera\.updateMatrixWorld\(\);(\s*)if \(this\.dirty\)/;
  if (!restore.test(text) || !before.test(text) || !lift.test(text)) throw new Error("scene code changed: camera patch no longer fits");
  const walls = /const renderedRuns = ([^;]+);/; if (!walls.test(text)) throw new Error("scene code changed: lap wall patch no longer fits");
  return stage + lapWalls + camApply + text.replace(walls, "const renderedRuns = globalThis.__lapRuns(this, inputLift, channelWorld, $1);").replace(restore, m => `if (this.__camSaved) { this.camera.position.copy(this.__camSaved[0]); this.camera.fov = this.__camSaved[1]; this.camera.updateProjectionMatrix(); this.__camSaved = null; } ${m}`)
    .replace(lift, "$1(self.__cam && this.__reach || this.sphericalScratch.radius)")
    .replace(before, (_, gap) => `this.camera.updateMatrixWorld();${gap}if (self.__cam && headingPose) globalThis.__camApply(this, headingPose);${gap}if (this.dirty)`);
};
/** The car body as a flat matte surface at its usual darkness, without the polished-metal highlight. */
export const matte = ctx => ctx.route(/CarBody\.tsx/, async r => {
  const q = await r.fetch(), text = await q.text(), metal = /MeshStandardMaterial(\(\{[^}]*?)metalness:\s*0?\.7,\s*roughness:\s*0?\.25,/, tint = /replacement\?\.color\.copy\((.*)\);/;
  if (!metal.test(text) || !tint.test(text)) throw new Error("scene code changed: matte car patch no longer fits");
  console.log("matte car");
  await r.fulfill({ response: q, body: text.replace(metal, "MeshLambertMaterial$1").replace(tint, (m, c) => `replacement?.color.copy(${c}).multiplyScalar(solid === "solid" ? 0.3 : 1);`) });
});
// The tire mesh repeats every 22.5 degrees, so real wheel speed strobes and looks frozen: hold it under about 8 degrees a frame.
// Five solid tread bars on the near side make the turning readable from a distance.
const treads = `\nfunction __treads(w) {
  const tire = w.geometries.tire, { radiusTop: r, height } = tire.parameters;
  if (!w.__bars) { w.__bars = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.95, depthTest: false });
    for (let i = 0; i < 5; i++) { const g = new THREE.CylinderGeometry(r * 1.01, r * 1.01, height, 2, 1, true, i * Math.PI * 0.4, 0.2); g.rotateX(Math.PI / 2); const m = new THREE.Mesh(g, w.__bars); m.renderOrder = 11; w.spin.add(m); } }
  const shown = w.meshes[0].visible ? w.meshes[0] : w.meshes[3]; w.__bars.color.copy(shown.material.color).lerp(new THREE.Color(1, 1, 1), 0.35);
}`;
export const slowWheels = t => {
  const spin = "rotationSpeed * elapsed * playbackSpeed", start = "if (playing && elapsed > 0";
  if (!t.includes(spin) || !t.includes(start) || !t.includes("* as THREE")) throw new Error("scene code changed: wheel patch no longer fits");
  return t.replace(spin, "4.2 * Math.tanh(rotationSpeed * playbackSpeed * (self.__spin ?? .085) / 4.2) * elapsed").replace(start, "__treads(resource); " + start) + treads;
};
/** Opens a replay with only the given panel in its dock (none for the AI chat), without saving that layout. */
export async function dock(ctx, panel, width = 420) {
  const known = ["classic", "basics", "current", "corners", "car", "braking", "traction", "hybrid"], ids = panel ? [panel] : [];
  const layout = { widths: panel ? { [panel]: width } : {}, railWidth: null, docked: ids, order: ids, knownPresets: known, pages: [], activePage: 0 };
  await ctx.addInitScript(() => { for (const k of ["replay-telemetry-open", "replay-data-open", "replay-insights-open"]) localStorage.setItem(k, "true"); });
  if (!panel) await ctx.addInitScript(() => localStorage.setItem("replay-panel-width-dock-hidden", "true"));
  await ctx.route(u => u.pathname.startsWith("/api/settings/panel-layouts"), r => r.fulfill({ json: layout }));
  await ctx.route(u => u.pathname === "/api/settings", async r => { if (r.request().method() !== "GET") return r.fallback(); const q = await r.fetch(), s = await q.json(); await r.fulfill({ response: q, json: { ...s, panelLayouts: { ...s.panelLayouts, "replay-panel-width": layout } } }); });
}
