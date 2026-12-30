import { REPO, WORK } from "./lib.mjs"; import { chromium } from "@playwright/test"; import { mkdirSync, rmSync, readFileSync, writeFileSync } from "node:fs"; import { spawn, execFileSync } from "node:child_process";
const ctl = (u, s) => writeFileSync(`${WORK}/ctl.json`, JSON.stringify({ until: u * 1000, speed: s })), pos = () => { try { return Number(readFileSync(`${WORK}/pos`, "utf8")) / 1000; } catch { return 0; } }, zz = ms => new Promise(r => setTimeout(r, ms));
async function page(b,url,w,h,dsf){const c=await b.newContext({viewport:{width:w,height:h},deviceScaleFactor:dsf,colorScheme:"dark"});const p=await c.newPage();p.setDefaultTimeout(60000);await p.addInitScript(()=>{const o=performance.now.bind(performance);window.__rn=o;performance.now=()=>window.__v??o()});await p.route(/DashboardCardWidgets\.tsx/,async r=>{const q=await r.fetch(),t=await q.text(),u=t.replace(/feed\.frame\?\.context\.pit \?\? null/,'Object.assign({},feed.frame?.context.pit,{raceLapsRemaining:12,raceLapsRemainingSource:"laps",pitRequired:true,pitInLaps:2.4,limitedBy:"tires",fuelLapsRemaining:12.6,fuelToFinish:null,fuelToAdd:null,strategy:null})');console.log("pit demo",u!==t);await r.fulfill({response:q,body:u})});
// The damage widget turns a tire yellow from 1% wear and rounds wear down; the gauges stay green and round health to nearest.
// Side by side they look contradictory, so while filming the gauges take the damage widget's color scale and rounding.
await p.route(/PitEstimate\.tsx|live-strategy-state\.ts/,async r=>{const q=await r.fetch(),t=await q.text(),u=t.replace(/health === null \? ("[^"]+") : tireHealthPctColor\(health\)/,'health === null ? $1 : (health > 99 ? "var(--severity-nominal)" : health > 70 ? "var(--severity-caution)" : tireHealthPctColor(health))').replace(/const health = (wearHealth\([^;]*\));/,"const rawHealth = $1, health = rawHealth === null ? null : Math.ceil(rawHealth);").replaceAll("tire.health.toFixed(0)","Math.ceil(tire.health).toFixed(0)");console.log("gauge match",/PitEstimate/.test(r.request().url())?"rounding":"color",u!==t);await r.fulfill({response:q,body:u})});await p.goto("http://127.0.0.1:5917"+url,{waitUntil:"commit",timeout:90000});return p}

// `node overlays.mjs tiregauges,damage` films only those; no names films all.
const only = process.argv[2]?.split(","), O = Object.fromEntries(Object.entries({ radar: [300, 300], brakepoints: [537, 209], delta: [640, 80], standings: [420, 280], trackzoom: [420, 420], pitwindow: [420, 360], damage: [420, 360], tiregauges: [525, 375], segments: [640, 120], inputs: [640, 260] }).filter(([id]) => !only || only.includes(id)));
const CSS=`.tsqd-parent-container,[class*=TanStackRouterDevtools],[id*=devtools],[data-testid*=devtools],[aria-label*="TanStack"],[class*=devtools]{display:none!important}`;
ctl(0, 0); writeFileSync(`${WORK}/pos`, "0");
const feed = spawn("node", [`${import.meta.dirname}/feed.mjs`, `${REPO}/packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-09T21-34-10-190Z.bin.gz`], { stdio: "inherit" });
await zz(2500); ctl(355, 2.5); while (pos() < 354.9) await zz(100); ctl(452.5, 1);
const b = await chromium.launch({ args: [`--use-angle=${process.platform === "darwin" ? "metal" : process.platform === "win32" ? "d3d11" : "vulkan"}`, "--enable-gpu", "--ignore-gpu-blocklist", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"] }), P = {};
for (const [id, [w, h]] of Object.entries(O)) {
  const p = P[id] = await page(b, `/overlay?widget=${id === "trackzoom" ? "trackmap&zoom=proximity&zoomLevel=1.5" : id}&unit=metric&reference=session`, w, h, 4);
  await p.waitForFunction(() => document.body?.innerText.trim().length > 0, null, { timeout: 25000 }).catch(() => console.log("empty", id, pos())); await p.addStyleTag({ content: CSS });
}
ctl(453.45, 1); while (pos() < 453.44) await zz(30);
for (const k of Object.keys(O)) { rmSync(`f/${k}`, { recursive: true, force: true }); mkdirSync(`f/${k}`, { recursive: true }); }
for (let i = 0; i < 225; i++) { ctl(453.5 + i / 30, 1000); await zz(150); await P.standings?.evaluate(()=>{const N=["L. Moretti","You","J. Hartley","T. Vermeer","S. Lindqvist","R. Okafor","M. Duarte","K. Sato"];let k=0;for(const e of document.querySelectorAll("body *"))if(!e.children.length){const t=e.textContent.trim();if(t==="Player"||N.includes(t)){const n=N[k++]??"";if(t!==n)e.firstChild.data=n}else if(/^\+[−-]/.test(t))e.style.visibility="hidden"}});
  await Promise.all(Object.entries(P).map(([id, p]) => p.screenshot({ path: `f/${id}/${String(i).padStart(4, "0")}.png`, omitBackground: true }))); }
await b.close(); feed.kill();
const look = { trackzoom: ["0x0c1317", ",format=gbrp,dilation,dilation,dilation,dilation,eq=gamma=2.0:contrast=1.3"], standings: ["0x090c0f", ",drawbox=x=1430:y=970:w=205:h=85:c=0x060c0f:t=fill"] };
for (const id of Object.keys(O)) { const [bg, after] = look[id] ?? ["0x090c0f", ""];
  execFileSync("ffmpeg", ["-v", "error", "-y", "-framerate", "30", "-i", `f/${id}/%04d.png`, "-filter_complex", `[0]format=rgba,split[a][b];[a]drawbox=c=${bg}:t=fill:replace=1[c];[c][b]overlay=format=auto${after},crop=trunc(iw/2)*2:trunc(ih/2)*2`, "-c:v", "libx264", "-crf", "12", "-pix_fmt", "yuv420p", `clips80/ov80-${id}.mp4`]); }
console.log("done");
process.exit();
