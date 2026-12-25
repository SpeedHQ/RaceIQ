import { WORK } from "./lib.mjs";
// node feed.mjs <file.bin.gz> ; control via ctl.json in the work folder {until: ms, speed}
import { readFileSync, writeFileSync } from "node:fs"; import { gunzipSync } from "node:zlib"; import { createSocket } from "node:dgram";
const d = gunzipSync(readFileSync(process.argv[2])), s = createSocket("udp4"), P = []; let o = 0;
let T = 0, prev = null;
while (o + 4 <= d.length) { const l = d.readUInt32LE(o); if (o + 4 + l > d.length) break; const b = d.subarray(o + 4, o + 4 + l); if (l >= 29) { const t = b.readFloatLE(15) * 1000; if (prev !== null) T += Math.max(0, Math.min(t - prev, 200)); prev = t; } if (!(l >= 30 && b[6] === 4 && b[29] < 6 && T - (P[0]?.[0] ?? 0) > 300000)) P.push([T, b]); o += 4 + l; }
const t0 = P[0][0]; console.log(P.length, "packets", (P.at(-1)[0] - t0) / 1000, "s");
let i = 0, g = Number(process.argv[3] ?? 0) * 1000, last = performance.now(); while (i < P.length && P[i][0] - t0 < g) i++;
setInterval(() => { let c; try { c = JSON.parse(readFileSync(WORK + "/ctl.json", "utf8")); } catch { return; }
 const n = performance.now(); if (g < c.until) g = Math.min(c.until, g + (n - last) * c.speed); last = n;
 while (i < P.length && P[i][0] - t0 <= g) s.send(P[i++][1], 15917, "127.0.0.1");
 writeFileSync(WORK + "/pos", String(g)); if (i >= P.length) process.exit(); }, 4);
