// The ending: seven recorded laps of seven different circuits joined into one unbroken pedal ribbon. Each lap is wiped from its start line while the ribbon draws the next, so only one circuit stands at a time.
// `laps/` holds the recorded driving line and pedal inputs of each lap, in metres from its start line.
import { readFileSync } from "node:fs";

const WIDE = 2150, DEEP = 1250, FOV = 48, ASPECT = 16 / 9, SPIN = 1, RAD = Math.PI / 180;
// Where each circuit sits as seen from the last frame ([right, away] metres from the F1 circuit) and how far it is turned.
export const PLACES = [["navarra", [1950, -150], 180], ["lusail", [3900, 120], 200], ["road-america", [5850, -150], 20], ["daytona", [7800, 120], 320], ["bahrain-outer", [9750, -150], 100], ["brands-hatch", [11700, 120], 20]];
const smooth = (a, b, v) => { const u = Math.max(0, Math.min(1, (v - a) / (b - a))); return u * u * u * (u * (6 * u - 15) + 10); };
const mix = (a, b, u) => a + (b - a) * u;
const box = P => { const x = P.map(q => q[0]), z = P.map(q => q[2]), r = [Math.min(...x), Math.max(...x), Math.min(...z), Math.max(...z)]; return { x: (r[0] + r[1]) / 2, z: (r[2] + r[3]) / 2, d: Math.hypot(r[1] - r[0], r[3] - r[2]) }; };
/** Monotone curve through [x, y] pairs, so the pull-out never reverses. */
const curve = K => v => {
  const w = K.slice(1).map((k, i) => k[0] - K[i][0]), d = w.map((q, i) => (K[i + 1][1] - K[i][1]) / q), n = K.length;
  const m = K.map((_, i) => i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : 3 * (w[i - 1] + w[i]) / ((2 * w[i] + w[i - 1]) / d[i - 1] + (w[i] + 2 * w[i - 1]) / d[i]));
  let i = K.findIndex(k => k[0] > v) - 1; if (i < 0) i = n - 2;
  const u = Math.max(0, Math.min(1, (v - K[i][0]) / w[i])), s = u * u, c = s * u;
  return (2 * c - 3 * s + 1) * K[i][1] + (c - 2 * s + u) * w[i] * m[i] + (3 * s - 2 * c) * K[i + 1][1] + (c - s) * w[i] * m[i + 1];
};
const heading = (P, i) => { const n = P.length, a = P[(i - 8 + n) % n], b = P[(i + 8) % n], l = Math.hypot(b[0] - a[0], b[2] - a[2]); return [(b[0] - a[0]) / l, (b[2] - a[2]) / l]; };

export const LAP_SECONDS = 79.328;
/** Lap time at which the camera starts to pull out: in Turn 1, just after the driver finished the lap before. */
export const PULL_OUT = 17.2;
// `lead` seconds ride along before the pull-out starts, with the car held left of centre to leave room for the engineer.
export function chain(places = PLACES, { lead = 0, take = 9.6 } = {}) {
  const load = n => JSON.parse(readFileSync(`${import.meta.dirname}/laps/${n}.json`, "utf8")), f1 = load("mexico-city"), B0 = box(f1.path), ground = f1.path.reduce((a, q) => a + q[1], 0) / f1.path.length;
  const near = Math.round(PULL_OUT / LAP_SECONDS * f1.path.length), go = heading(f1.path, near);
  // Azimuth of the camera around its target: starts behind the car's left shoulder and turns one way.
  const turn = mir => Math.atan2(-go[1], -go[0]) + mir, az0 = turn(25 * RAD * SPIN), az1 = az0 + SPIN * 128 * RAD;
  const away = [-Math.cos(az1), -Math.sin(az1)], right = [-away[1], away[0]];
  const throttle = f1.runs.reduce((b, r) => { for (const q of r.pts) if (q[5] > b.lift) b = { lift: q[5], side: r.side, color: r.color }; return b; }, { lift: 0 });
  const green = f1.runs.filter(r => parseInt(r.color.slice(3, 5), 16) > parseInt(r.color.slice(1, 3), 16)).reduce((a, r) => r.pts.length > a.pts.length ? r : a, { pts: [] });
  const top = Math.max(...green.pts.map(q => q[5]));
  const laps = places.map(([name, at, angle]) => {
    const lap = load(name), B = box(lap.path), low = lap.path.reduce((a, q) => a + q[1], 0) / lap.path.length, c = Math.cos(angle * RAD), s = Math.sin(angle * RAD);
    // As large as fits across the final view without reaching the caption.
    const spread = d => { const v = lap.path.map(q => ((q[0] - B.x) * c - (q[2] - B.z) * s) * d[0] + ((q[0] - B.x) * s + (q[2] - B.z) * c) * d[1]); return Math.max(...v) - Math.min(...v); }, k = Math.min(WIDE / spread(right), DEEP / spread(away));
    const cx = B0.x + right[0] * at[0] + away[0] * at[1], cz = B0.z + right[1] * at[0] + away[1] * at[1];
    const put = q => { const x = (q[0] - B.x) * k, z = (q[2] - B.z) * k; return [cx + x * c - z * s, ground + (q[1] - low) * k, cz + x * s + z * c]; };
    return { path: lap.path.map(put), runs: lap.runs.map(r => { const step = Math.max(1, Math.round(lap.path.length / 1100)); return { ...r, pts: r.pts.filter((_, i) => i % step === 0 || i === r.pts.length - 1).map(q => [...put(q), q[3] * c - q[4] * s, q[3] * s + q[4] * c, q[5], q[6]]) }; }) };
  });
  const parts = []; let from = f1.path;
  for (const lap of laps) {
    const a = from[0], b = lap.path[0], da = heading(from, 0), db = heading(lap.path, 0), reach = Math.hypot(b[0] - a[0], b[2] - a[2]) * 0.42, pts = [];
    const p1 = [a[0] + da[0] * reach, a[2] + da[1] * reach], p2 = [b[0] - db[0] * reach, b[2] - db[1] * reach];
    for (let i = 0; i <= 120; i++) { const u = i / 120, v = 1 - u, w = [v * v * v, 3 * v * v * u, 3 * v * u * u, u * u * u], e = [3 * v * v, 6 * v * u, 3 * u * u];
      const dx = e[0] * (p1[0] - a[0]) + e[1] * (p2[0] - p1[0]) + e[2] * (b[0] - p2[0]), dz = e[0] * (p1[1] - a[2]) + e[1] * (p2[1] - p1[1]) + e[2] * (b[2] - p2[1]), l = Math.hypot(dx, dz);
      pts.push([w[0] * a[0] + w[1] * p1[0] + w[2] * p2[0] + w[3] * b[0], mix(a[1], b[1], u), w[0] * a[2] + w[1] * p1[1] + w[2] * p2[1] + w[3] * b[2], dx, dz, l]); }
    parts.push({ link: pts }, { lap }); from = lap.path;
  }
  // The side normal follows the recorded convention, measured on the F1 lap itself.
  const mid = green.pts[green.pts.length >> 1], at = f1.path.reduce((b, q, i) => { const d = Math.hypot(q[0] - mid[0], q[2] - mid[2]); return d < b[0] ? [d, i] : b; }, [1 / 0, 0])[1], g = heading(f1.path, at), hand = Math.sign(mid[3] * -g[1] + mid[4] * g[0]) || 1;
  const length = P => P.slice(1).reduce((a, q, i) => a + Math.hypot(q[0] - P[i][0], q[2] - P[i][2]), 0);
  // Along the ribbon: the F1 lap is 0 to 1, then every link and lap takes one more unit.
  const runs = f1.runs.map(r => ({ ...r, pts: r.pts.filter((_, i) => i % 2 === 0 || i === r.pts.length - 1).map(q => [...q]) })), pen = [];
  parts.forEach((p, i) => {
    const f0 = i + 1;
    if (p.link) { runs.push({ side: green.side, color: green.color, pts: p.link.map(([x, y, z, dx, dz, l], j) => [x, y, z, -dz / l * hand, dx / l * hand, top, f0 + j / 120]) }); p.link.forEach((q, j) => pen.push([f0 + j / 120, q[0], q[1], q[2]])); }
    else { for (const r of p.lap.runs) runs.push({ side: r.side, color: r.color, pts: r.pts.map(q => [...q.slice(0, 6), f0 + q[6]]) }); p.lap.path.forEach((q, j, P) => { if (j % 10 === 0) pen.push([f0 + j / P.length, ...q]); }); }
  });
  for (const r of runs) for (const q of r.pts) for (let j = 0; j < 7; j++) q[j] = +q[j].toFixed(j < 3 ? 2 : 5);
  const view = (aim, D, az, el) => {
    const f = [-Math.cos(az) * Math.cos(el), -Math.sin(el), -Math.sin(az) * Math.cos(el)], r = [-f[2], 0, f[0]], rl = Math.hypot(...r), R = r.map(v => v / rl), U = [R[1] * f[2] - R[2] * f[1], R[2] * f[0] - R[0] * f[2], R[0] * f[1] - R[1] * f[0]], pos = aim.map((v, j) => v - f[j] * D), h = Math.tan(FOV / 2 * RAD);
    return q => { const v = q.map((x, j) => x - pos[j]), dot = w => v[0] * w[0] + v[1] * w[1] + v[2] * w[2], z = dot(f); return [dot(R) / (z * h * ASPECT), dot(U) / (z * h), z]; };
  };
  const centres = [[B0.x, B0.z], ...laps.map(l => { const b = box(l.path); return [b.x, b.z]; })], START = 3.3, STAGES = [1, 0.9, 0.85, 0.8, 0.8, 0.95], begin = i => START + STAGES.slice(0, i).reduce((a, q) => a + q, 0);
  // One stage per circuit: the pen crosses the link, then draws the lap; the eraser starts just behind and is done before the lap closes.
  const reveal = v => { let head = 1, tail = 0; for (let i = 0; i < laps.length; i++) { const u = (v - begin(i)) / STAGES[i]; if (u <= 0) break; head = 1 + 2 * i + (u < 0.3 ? u / 0.3 : 1 + Math.min(1, (u - 0.3) / 0.7)); const e = Math.max(0, Math.min(1, (u - 0.06) / 0.62)); tail = 2 * i + (e < 0.7 ? e / 0.7 : 1 + (e - 0.7) / 0.3); } return [head, tail]; };
  // Seconds of the 9.6 s take; longer takes stretch.
  const far = curve([[0, 9.7], [1, 11.5], [2, 48], [2.6, 260], [3.3, 1450], [3.9, 1800], [5.5, 1960], [9.6, 2080]].map(([a, b]) => [a, Math.log(b)])), el = curve([[0, 11], [0.5, 15], [1.2, 32], [2, 40], [3.2, 43], [4.6, 45], [9.6, 47]]), spin = curve([[0, 0], [1, 0.015], [1.6, 0.08], [2.6, 0.32], [4, 0.64], [6, 0.86], [9.6, 1]]);
  const state = v => { const w = smooth(2.1, 3.6, v), az = mix(az0, az1, spin(v)), e = el(v) * RAD, d = Math.exp(far(v)); return { w, d, az, e, aim: [0, 1].map(j => laps.reduce((a, _, i) => a + (centres[i + 1][j] - centres[i][j]) * smooth(begin(i) - 0.25, begin(i) + STAGES[i] * 0.85, v), centres[0][j])).toSpliced(1, 0, ground), off: [Math.cos(az) * Math.cos(e) * d, Math.sin(e) * d, Math.sin(az) * Math.cos(e) * d] }; };
  const r = (v, n = 3) => +v.toFixed(n), total = lead + take, clock = u => Math.max(0, u * total - lead) * 9.6 / take, KEYS = Math.round(96 * total / take), cam = Array.from({ length: KEYS + 1 }, (_, i) => { const v = clock(i / KEYS), q = state(v), aside = lead ? 3.1 * (1 - smooth(lead - 0.55, lead + 0.95, i / KEYS * total)) : 0; return { t: r(i / KEYS, 5), scenery: r(1 - smooth(1.9, 3, v)), edges: r(1 - smooth(2.6, 3.4, v)), a: [...q.aim.map(x => r(x, 2)), r(q.w, 4), r(Math.sin(q.az) * aside), 0, r(-Math.cos(q.az) * aside)], p: q.off.map(x => r(x)), fa: "to", fp: "+", fov: FOV }; });
  const ribbon = Array.from({ length: 193 }, (_, i) => reveal(clock(i / 192)).map(x => r(x, 4)));
  return { runs, ribbon, from: (lead + START * take / 9.6) / total, cam, debug: { pen, laps, f1, view, state, reveal, near } };
}
