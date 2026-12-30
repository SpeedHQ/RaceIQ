// The finale's field of laps: one circuit per place, drawn from the app's own racing lines, in metres around its centre.
import { readFileSync, readdirSync } from "node:fs";
import { chain } from "./chain.mjs";
const ROOT = new URL("../../../../packages/", import.meta.url).pathname.replace(/^\/(\w:)/, "$1");
const PICKS = {
  "game-ac-evo": "austin donington fuji imola kyalami laguna-seca monza mount-panorama nordschleife nurburgring oulton-park paul-ricard road-atlanta sebring spa suzuka watkins-glen",
  "game-acc": "budapest catalunya indianapolis misano silverstone snetterton spielberg valencia zandvoort zolder",
  "game-f1-2025": "baku interlagos jeddah las-vegas melbourne miami monaco montreal shanghai singapore yas-marina",
  "game-fm-2023": "hockenheim-250 homestead-1111 le-mans-100 lime-rock-880 maple-valley-67 mid-ohio-1450 mugello-35",
};
const POINTS = 240;
function resample(P, n) {
  const at = [0]; for (let i = 1; i < P.length; i++) at.push(at[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  const out = []; for (let k = 0, i = 0; k < n; k++) { const d = at.at(-1) * k / (n - 1); while (i < P.length - 2 && at[i + 1] < d) i++; const u = (d - at[i]) / (at[i + 1] - at[i] || 1); out.push([P[i][0] + (P[i + 1][0] - P[i][0]) * u, P[i][1] + (P[i + 1][1] - P[i][1]) * u]); }
  return out;
}
const centred = P => { const xs = P.map(q => q[0]), ys = P.map(q => q[1]), x = (Math.min(...xs) + Math.max(...xs)) / 2, y = (Math.min(...ys) + Math.max(...ys)) / 2, size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)); return P.map(q => [+((q[0] - x) / size).toFixed(4), +((q[1] - y) / size).toFixed(4)]); };
/** Every circuit scaled to one unit across; `pedal` holds wall heights along the laps that were really recorded, throttle above zero and brake below. */
export function circuits() {
  const drawn = Object.entries(PICKS).flatMap(([game, names]) => names.split(" ").map(name => {
    const svg = readFileSync(`${ROOT}${game}/assets/tracks/${name}.track.svg`, "utf8"), d = svg.match(/raceiq-racing-line" d="([^"]+)"/)?.[1]; if (!d) throw new Error(name + " has no racing line");
    const P = d.split(/[ML]/)[1] === undefined ? [] : [...d.matchAll(/(-?[\d.]+)[ ,]+(-?[\d.]+)/g)].map(m => [+m[1], +m[2]]); return { name, path: centred(resample([...P, P[0]], POINTS)) };
  }));
  const dir = import.meta.dirname + "/laps/", recorded = readdirSync(dir).filter(f => f !== "mexico-city.json").map(f => {
    const lap = JSON.parse(readFileSync(dir + f, "utf8")), n = POINTS, pedal = Array(n).fill(0);
    for (const r of lap.runs) { const rgb = [1, 3].map(i => parseInt(r.color.slice(i, i + 2), 16)); if (r.color === "#999999") continue; const s = rgb[1] > rgb[0] ? 1 : -1; for (const q of r.pts) { const i = Math.min(n - 1, Math.round(q[6] * (n - 1))); if (s < 0 || !pedal[i]) pedal[i] = +(s * q[5]).toFixed(2); } }
    return { name: f.replace(".json", ""), path: centred(resample(lap.path.map(q => [q[0], q[2]]), n)), pedal };
  });
  return [...recorded, ...drawn];
}

const CELL = [2750, 2350], SIZE = 1950, HOME = [2, 2], COLUMNS = 9, ROWS = 6, LAP_SECONDS = 79.328, STEP = 1 / 60, FIRST = 2.8, LAST = 9.8;
const smooth = (a, b, v) => { const u = Math.max(0, Math.min(1, (v - a) / (b - a))); return u * u * u * (u * (6 * u - 15) + 10); };
/** The field around the filmed F1 lap, and a camera that leaves the filmed one without a jump, pulls back and pans along the field. `seconds` is the take's length; its camera runs on a 9.6 second clock. */
export function field(seconds) {
  const { debug: { f1, state, near } } = chain(), xs = f1.path.map(q => q[0]), zs = f1.path.map(q => q[2]), centre = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...zs) + Math.max(...zs)) / 2], ground = state(3).aim[1];
  const az1 = state(9.6).az, away = [-Math.cos(az1), -Math.sin(az1)], right = [-away[1], away[0]];
  const cells = []; for (let r = 0; r < ROWS; r++) for (let k = 0; k < COLUMNS; k++) if (k !== HOME[0] || r !== HOME[1]) cells.push([k, r]);
  // The laps with pedal walls stand where the camera looks longest; the rest fill the field in a fixed shuffled order.
  const front = [[3, 1], [4, 2], [3, 3], [5, 3], [6, 2], [5, 1]], all = circuits(), isFront = q => front.some(f => f[0] === q[0] && f[1] === q[1]), key = q => Math.sin(q[0] * 127.1 + q[1] * 311.7) * 43758.5453 % 1, rest = cells.filter(q => !isFront(q)).sort((a, b) => key(a) - key(b)), order = [...front, ...rest];
  if (all.length > order.length) throw new Error("more circuits than places");
  const laps = all.map((lap, i) => {
    const [k, r] = order[i], u = (k - HOME[0]) * CELL[0] + (r % 2 ? CELL[0] / 2 : 0), w = (r - HOME[1]) * CELL[1];
    const span = a => { const v = lap.path.map(q => q[0] * Math.sin(a) + q[1] * Math.cos(a)); return Math.max(...v) - Math.min(...v); }, turn = Array.from({ length: 36 }, (_, j) => j * Math.PI / 36).reduce((a, b) => span(b) < span(a) ? b : a), cs = Math.cos(turn), sn = Math.sin(turn);
    const at = lap.path.map(([x, y]) => { const a = (x * cs - y * sn) * SIZE + u, b = (x * sn + y * cs) * SIZE + w; return [Math.round(centre[0] + right[0] * a + away[0] * b), Math.round(centre[1] + right[1] * a + away[1] * b)]; });
    const ring = Math.hypot(k - HOME[0], (r - HOME[1]) * 0.8), chance = Math.abs(key([k + 9, r + 4]));
    return { path: at, pedal: lap.pedal, start: +(3.0 + Math.min(ring, 5) * 0.42 + chance * 0.9).toFixed(2), time: +(1.2 + chance * 0.9).toFixed(2) };
  });
  const camera = []; for (let v = FIRST; v <= LAST; v += STEP) {
    const q = state(Math.min(v, 9.6)), at = f1.path[(near + Math.round(v * seconds / 9.6 / LAP_SECONDS * f1.path.length)) % f1.path.length], pan = 0.55 * smooth(3.1, 7.2, v) + 0.45 * Math.max(0, (v - 3.1) / 6.5) ** 1.6, wide = smooth(3.0, 5.6, v), aim = [0, 1].map(j => at[j * 2] + (centre[j] - at[j * 2]) * q.w + right[j] * 9600 * pan + away[j] * 500 * wide);
    camera.push([aim[0], ground, aim[1], q.d * Math.exp(Math.log(3.7) * wide), q.az, q.e + 0.26 * wide].map(x => +x.toFixed(4)));
  }
  const f1Runs = f1.runs.map(r => ({ color: r.color, pts: r.pts.filter((_, i) => i % 4 === 0 || i === r.pts.length - 1).map(q => [+q[0].toFixed(1), +q[1].toFixed(1), +q[2].toFixed(1), +q[5].toFixed(2)]) }));
  return { ground, step: STEP, first: FIRST, laps, camera, f1: { path: f1.path.filter((_, i) => i % 6 === 0).map(q => q.map(x => +x.toFixed(1))), runs: f1Runs } };
}
