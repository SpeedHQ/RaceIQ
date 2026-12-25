import { resolve } from "node:path";

export const redline = process.argv.includes("rl");
export const HERE = import.meta.dirname;
export const OUT = resolve(HERE, "../../../tmp/promo");
export const PROJECT = redline ? `${OUT}/redline` : OUT;

export const round = (x, digits = 3) => Number(x.toFixed(digits));
// Times are written for "Heart on Red"; cuts move to Redline's faster beat, footage keeps its filmed speed.
export const R = redline ? 0.4807 / 0.51 : 1;
// Redline's last drop comes eight beats later, so its finale runs longer and the end card lands on it.
const beat = t => (redline && t >= 114.24 ? t + 4.08 : t) * R;
export const END = Math.round(beat(119.34) * 30) / 30;

// id, clip, start, end, skip into clip, speed, camera [time, x, y, scale, ease], fade-in, anchor y
const shots = [
["dv", "dive", 4.08, 9.18, 1.0, 1, [[4.08, 0.5, 0.5, 1], [9.18, 0.5, 0.5, 1]], 0, 540],
["spn", "sp", 9.18, 11.73, 0.3, 1, [[9.18, 0.5, 0.5, 1], [11.73, 0.5, 0.5, 1]], 0, 540],
["data", "dspinM", 11.73, 14.28, 0.4, 1, [[11.73, 0.86, 0.34, 2.5], [14.28, 0.86, 0.5, 2.5, "sine.inOut"]], 0, 540],
["ins", "ins97", 18.36, 22.44, 0.3, 1, [[18.36, 0.86, 0.5, 1.9], [19.7, 0.86, 0.5, 1.95], [20.5, 0.42, 0.48, 1.25, "power2.inOut"], [22.44, 0.42, 0.48, 1.3]], 0, 540],
["sus", "susE", 22.44, 26.52, 0.5, 1, [[22.44, 0.6, 0.42, 1.12], [26.52, 0.6, 0.42, 1.16]], 0, 540],
["ses", "sess97", 26.52, 30.6, 3.6, 1, [[26.52, 0.5, 0.42, 1.5], [30.6, 0.62, 0.46, 1.6, "sine.inOut"]], 0, 540],
["trk", "track96", 30.6, 34.68, 0.2, 1, [[30.6, 0.17, 0.42, 1.9], [34.68, 0.22, 0.56, 2.0, "sine.inOut"]], 0, 540],
["d1", "drv80", 34.68, 38.76, 0.2, 1, [[34.68, 0.5, 0.6, 1.45], [38.76, 0.5, 0.6, 1.52, "sine.out"]], 0, 540],
["gp", "gap", 38.76, 48.96, 0.1333, 1, [[38.76, 0.5, 0.5, 1], [48.96, 0.5, 0.5, 1]], 0, 540],
["voice", "voice96", 48.96, 59.16, 0, 1, [[48.96, 0.84, 0.8, 2.4], [51.6, 0.84, 0.8, 2.45], [52.5, 0.84, 0.3, 2.45, "power2.inOut"], [54.5, 0.84, 0.3, 2.5], [55.4, 0.36, 0.47, 1.4, "power2.inOut"], [59.16, 0.35, 0.47, 1.46]], 0, 540],
["ol", "ol", 59.16, 65.28, 0.2, 1, [[59.16, 0.41, 0.42, 1.22], [65.28, 0.41, 0.42, 1.22]], 0, 540],
["xa", "apply1", 65.28, 69.36, 1.0, 1, [[65.28, 0.86, 0.42, 2.4], [69.36, 0.86, 0.5, 2.4, "sine.inOut"]], 0, 540],
["chg", "setup-bar", 69.36, 73.44, 0, 1, [[69.36, 0.5, 0.5, 1], [73.44, 0.5, 0.5, 1]], 0, 540],
["xb", "apply2", 73.44, 77.52, 0.1, 1, [[73.44, 0.35, 0.35, 1.5], [74.2, 0.35, 0.35, 1.5], [75.2, 0.29, 0.66, 1.9, "power2.inOut"], [77.52, 0.29, 0.66, 1.95]], 0, 540],
["wng", "setup-wing", 77.52, 81.6, 0, 1, [[77.52, 0.5, 0.5, 1], [81.6, 0.5, 0.5, 1]], 0, 540],
["ovl", "rl", 81.6, 92.82, 0.1, 1, [[81.6, 0.5, 0.5, 1], [92.82, 0.5, 0.5, 1]], 0, 540],
["pace", "pace96", 92.82, 96.9, 0.3, 1, [[92.82, 0.2, 0.32, 2.0], [94.6, 0.3, 0.32, 2.0, "sine.inOut"], [95.6, 0.76, 0.32, 2.0, "power2.inOut"], [96.9, 0.76, 0.32, 2.05]], 0, 540],
["car", "car96", 96.9, 100.98, 0.2, 1, [[96.9, 0.26, 0.62, 1.6], [100.98, 0.48, 0.6, 1.4, "sine.inOut"]], 0, 540],
["home", "home96", 100.98, 105.06, 0.2, 1, [[100.98, 0.3, 0.2, 2.2], [102.2, 0.55, 0.2, 2.2, "sine.inOut"], [103.6, 0.5, 0.5, 1.0, "power2.inOut"], [105.06, 0.5, 0.5, 1.0]], 0, 540],
["fin", "fh", 105.06, 114.24, 0.1, 1, [[105.06, 0.5, 0.5, 1], [114.24, 0.5, 0.5, 1]], 0, 540]];

const cuts = [...new Set([0, ...shots.flatMap(([, , a, b]) => [a, b]), 69.36, 81.6, 119.34])].sort((a, b) => a - b);
/** A moment inside a shot: real seconds after its first frame, held back from the next cut if the shot got shorter. */
const inside = t => {
  if (cuts.includes(t)) return round(beat(t));
  const i = cuts.findIndex(c => c > t);
  return round(Math.min(beat(cuts[i - 1]) + t - cuts[i - 1], beat(cuts[i]) - Math.min(0.15, cuts[i] - t)));
};
const REDLINE_TAKES = { fh: "fhl", "setup-bar": "setup-bar-rl", "setup-wing": "setup-wing-rl" };
export const SHOTS = shots.map(([id, clip, a, b, skip, speed, cam, fade, anchor]) => [id, (redline && REDLINE_TAKES[clip]) || clip, round(beat(a)), round(beat(b)), skip, speed, cam.map(([t, ...c]) => [inside(t), ...c]), fade, anchor]);
export const shotEnd = shot => {
  const next = SHOTS[SHOTS.indexOf(shot) + 1];
  return round(shot[3] + (next?.[7] && Math.abs(next[2] - shot[3]) < 0.01 ? next[7] + 0.07 : 0));
};

export const OVERLAYS_AT = 81.6 * R, OVERLAYS_END = 88.74 * R;
// id, seconds after OVERLAYS_AT, x, y, width
const widgets = [["radar",.51,740,240,440],["brakepoints",1.02,40,40,500],["delta",1.53,680,40,560],["standings",2.04,40,258,460],["trackzoom",2.55,1540,40,340],["pitwindow",3.06,1560,404,320],["damage",3.57,1500,714,380],["tiregauges",4.08,40,711,460],["segments",4.59,720,128,480],["inputs",5.10,720,845,480]];
export const WIDGETS = widgets.map(([id, delay, x, y, w]) => [id, round(OVERLAYS_AT + delay * R), x, y, w]);
export const WIDGET_SIZE = {"pitwindow":[1680,1440],"segments":[2560,480],"damage":[1680,1440],"trackzoom":[1680,1680],"brakepoints":[2148,834],"tiregauges":[2100,1500],"timing":[2560,480],"delta":[2560,320],"standings":[1680,1120],"tires":[1680,1488],"radar":[1200,1200],"relative":[1680,544],"driving":[2560,800],"inputs":[2560,1040]};

// section id, start, end, fade-in, fade-out
export const ART = [
  ["art-open", 0, 4.08, 0, 0], ["art-sig", 14.28, 18.36, 0, 0], ["art-gap", 38.76, 48.96, 0, 0], ["art-change", 69.36, 73.44, 0, 0], ["art-wing", 77.52, 81.6, 0, 0], ["art-engineer", 88.74, 92.82, 0, 0], ["art-end", 114.24, 119.34, 0, 0],
].map(([id, a, b, fadeIn, fadeOut]) => [id, round(beat(a)), id === "art-end" ? END : round(beat(b)), fadeIn, fadeOut]);
// How much faster than drawn an illustration plays.
// These follow footage or a voice, so they keep real time in both versions.
export const REAL_TIME = ["art-gap", "art-engineer"];
export const ART_PACE = { "art-sig": 1.125, "art-change": 0.75, "art-wing": 0.375 };
export const CAPTIONS = [
  ["RaceIQ. <em>Sim racing telemetry.</em>", 4.25, 6.5, "b"], ["Your lap, reconstructed.", 6.65, 9.1, "b"], ["The numbers behind the slide.", 9.35, 11.7, "b"], ["Click a mistake. <em>See it happen.</em>", 18.5, 22.3, "b"],
  ["Watch the suspension work.", 22.6, 26.4, "b"], ["Check any moment of any session.", 26.7, 30.45, "b"], ["Know every corner of the track.", 30.75, 34.5, "b"], ["Know your driving style.", 34.85, 38.6, "t"],
  ["Compare two laps. <em>Find the time.</em>", 39.0, 43.7, "b"], ["0.4 seconds, <em>lost in this corner.</em>", 44.0, 48.8, "b"], ["Ask your AI coach out loud.", 49.1, 52.0, "t"], ["Your AI coach answers out loud.", 52.6, 54.6, "b"], ["Click a corner. <em>See it on track.</em>", 55.0, 59, "b"],
  ["Drive the target line.", 59.4, 65.1, "b"], ["AI suggests one setup change.", 65.5, 69.2, "t"], ["Softer front bar. <em>More front grip.</em>", 69.6, 73.3, "b"], ["Compare laps before and after.", 73.65, 77.4, "t"], ["Next: less wing, <em>less drag.</em>", 77.7, 81.45, "b"],
  ["Overlays while you race.", 82.1, 85.5, "c"], ["See your pace improve.", 93.0, 96.75, "b"], ["Your history with each car.", 97.1, 100.85, "b"], ["All your racing in one place.", 101.2, 104.9, "b"], ["Throttle in <em class=\"go\">green</em>. Brakes in <em class=\"stop\">red</em>.", 105.4, 112.6, "b"],
].map(([text, a, b, place]) => [text, inside(a), inside(b), place]);
export const SHADES = [
  [4.08, 11.73, "b"], [18.36, 34.6, "b"], [34.68, 38.7, "t"], [43.9, 48.9, "b"], [48.96, 52.2, "t"], [52.5, 65.2, "b"], [65.3, 69.3, "t"], [73.44, 77.5, "t"], [81.9, 85.6, "b"], [92.82, 112.8, "b"],
].map(([a, b, place]) => [inside(a), inside(b), place]);

export const VOICES = [["driver", 49.627], ["answer", 52.513], ["caution", 89.35]].map(([id, at]) => [id, inside(at)]);
