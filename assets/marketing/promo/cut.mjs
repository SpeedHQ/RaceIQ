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
["spn", "sp", 9.18, 14.28, 0.3, 1, [[9.18, 0.5, 0.5, 1]], 0, 540],
["data", "spdata", 9.18, 14.28, 0.3, 1, [[9.18, 0.5, 0.5, 1]], 0, 540],
["ins", "ins97", 18.36, 22.44, 0.3, 1, [[18.36, 0.86, 0.5, 1.9], [19.7, 0.86, 0.5, 1.95], [20.5, 0.42, 0.48, 1.25, "power2.inOut"], [22.44, 0.42, 0.48, 1.3]], 0, 540],
["sus", "susE", 22.44, 26.52, 0.5, 1, [[22.44, 0.6, 0.42, 1.12], [26.52, 0.6, 0.42, 1.16]], 0, 540],
["home", "home96", 26.52, 30.6, 0.2, 1, [[26.52, 0.3, 0.2, 2.2], [27.74, 0.55, 0.2, 2.2, "sine.inOut"], [29.14, 0.5, 0.5, 1.0, "power2.inOut"], [30.6, 0.5, 0.5, 1.0]], 0, 540],
["ol", "ol", 30.6, 34.68, 0.2, 1, [[30.6, 0.41, 0.42, 1.22], [34.68, 0.41, 0.42, 1.22]], 0, 540],
["ses", "sess97", 34.68, 38.76, 3.6, 1, [[34.68, 0.5, 0.42, 1.5], [38.76, 0.62, 0.46, 1.6, "sine.inOut"]], 0, 540],
["gp", "gap", 38.76, 48.96, 0.1333, 1, [[38.76, 0.5, 0.5, 1], [48.96, 0.5, 0.5, 1]], 0, 540],
["voice", "voice96", 48.96, 59.16, 0, 1, [[48.96, 0.84, 0.8, 2.4], [51.6, 0.84, 0.8, 2.45], [52.5, 0.84, 0.3, 2.45, "power2.inOut"], [54.5, 0.84, 0.3, 2.5], [55.4, 0.36, 0.47, 1.4, "power2.inOut"], [59.16, 0.35, 0.47, 1.46]], 0, 540],
["set", "setup", 59.16, 77.52, 0, 1, [[59.16, 0.5, 0.5, 1], [77.52, 0.5, 0.5, 1]], 0, 540],
["ovl", "rl", 81.6, 88.74, 0.1, 1, [[81.6, 0.5, 0.5, 1], [88.74, 0.5, 0.5, 1]], 0, 540],
["trk", "track96", 88.74, 92.82, 0.2, 1, [[88.74, 0.17, 0.42, 1.9], [92.82, 0.22, 0.56, 2.0, "sine.inOut"]], 0, 540],
["pace", "pace98", 92.82, 96.9, 0.2, 1, [[92.82, 0.5, 0.42, 1], [96.9, 0.5, 0.42, 1.03, "sine.inOut"]], 0, 540],
["d1", "drv80", 96.9, 100.98, 0.2, 1, [[96.9, 0.5, 0.6, 1.45], [100.98, 0.5, 0.6, 1.52, "sine.out"]], 0, 540],
["car", "car96", 100.98, 105.06, 0.2, 1, [[100.98, 0.26, 0.62, 1.6], [105.06, 0.48, 0.6, 1.4, "sine.inOut"]], 0, 540],
["fin", "fh", 105.06, 114.24, 0.1, 1, [[105.06, 0.5, 0.5, 1], [114.24, 0.5, 0.5, 1]], 0, 540]];

const cuts = [...new Set([0, ...shots.flatMap(([, , a, b]) => [a, b]), 64.26, 68.34, 71.4, 74.46, 119.34])].sort((a, b) => a - b);
/** A moment inside a shot: real seconds after its first frame, held back from the next cut if the shot got shorter. */
const inside = t => {
  if (cuts.includes(t)) return round(beat(t));
  const i = cuts.findIndex(c => c > t);
  return round(Math.min(beat(cuts[i - 1]) + t - cuts[i - 1], beat(cuts[i]) - Math.min(0.15, cuts[i] - t)));
};
const REDLINE_TAKES = { fh: "fhl", setup: "setupl" };
export const SHOTS = shots.map(([id, clip, a, b, skip, speed, cam, fade, anchor]) => [id, (redline && REDLINE_TAKES[clip]) || clip, round(beat(a)), round(beat(b)), skip, speed, cam.map(([t, ...c]) => [inside(t), ...c]), fade, anchor]);
// How a shot comes in when it is not a hard cut. "grow" opens out of something in the shot before it ([x, y, width, height] on screen),
// "sweep" follows a playhead across the frame, "push" slides both screens along. Each starts on the beat; the shot before keeps running underneath.
export const JOINS = {
  sus: { kind: "grow", from: [1665, 880, 255, 90], time: 0.55 }, home: { kind: "push", x: 0, y: 1, time: 0.5 }, ol: { kind: "grow", from: [150, 75, 415, 220], time: 0.55 }, ses: { kind: "sweep", time: 0.6 },
  trk: { kind: "grow", from: [1540, 40, 340, 340], time: 0.55 }, pace: { kind: "push", x: 1, y: 0, time: 0.5 }, d1: { kind: "push", x: 0, y: 1, time: 0.5 }, car: { kind: "push", x: 1, y: 0, time: 0.5 }, fin: { kind: "grow", from: [0, 0, 1117, 490], time: 0.55 },
};
export const shotEnd = shot => {
  const next = SHOTS[SHOTS.indexOf(shot) + 1], join = JOINS[next?.[0]];
  if (join) return round(shot[3] + join.time + 0.07);
  return round(shot[3] + (next?.[7] && Math.abs(next[2] - shot[3]) < 0.01 ? next[7] + 0.07 : 0));
};

// The app's data panel beside the slide: the car keeps its size while the panel slides in, then grows.
// "left" and "width" locate the panel in the filmed app page; stops are [time, panel width on screen, first page row shown].
export const SPLIT = { car: "spn", panel: "data", left: 1344, width: 576, slide: [inside(9.7), inside(10.4)], grow: [inside(10.4), inside(14.28)], from: [620, 77], to: [960, 390] };

export const OVERLAYS_AT = 81.6 * R, OVERLAYS_END = 88.74 * R;
// id, seconds after OVERLAYS_AT, x, y, width
const widgets = [["radar",.51,740,240,440],["brakepoints",1.02,40,40,500],["delta",1.53,680,40,560],["standings",2.04,40,258,460],["trackzoom",2.55,1540,40,340],["pitwindow",3.06,1560,404,320],["damage",3.57,1500,714,380],["tiregauges",4.08,40,711,460],["segments",4.59,720,128,480],["inputs",5.10,720,845,480]];
export const WIDGETS = widgets.map(([id, delay, x, y, w]) => [id, round(OVERLAYS_AT + delay * R), x, y, w]);
export const WIDGET_SIZE = {"pitwindow":[1680,1440],"segments":[2560,480],"damage":[1680,1440],"trackzoom":[1680,1680],"brakepoints":[2148,834],"tiregauges":[2100,1500],"timing":[2560,480],"delta":[2560,320],"standings":[1680,1120],"tires":[1680,1488],"radar":[1200,1200],"relative":[1680,544],"driving":[2560,800],"inputs":[2560,1040]};

// section id, start, end, fade-in, fade-out
export const ART = [
  ["art-open", 0, 4.08, 0, 0], ["art-sig", 14.28, 18.36, 0, 0], ["art-gap", 38.76, 48.96, 0, 0], ["art-ask", 59.16, 64.26, 0, 0], ["art-change", 64.26, 68.34, 0, 0.3], ["art-wing", 71.4, 74.46, 0.2, 0.3], ["art-flow", 77.52, 81.6, 0, 0], ["art-end", 114.24, 119.34, 0, 0],
].map(([id, a, b, fadeIn, fadeOut]) => [id, round(beat(a)), id === "art-end" ? END : round(beat(b)), fadeIn, fadeOut]);
// How much faster than drawn an illustration plays.
// These follow footage or a voice, so they keep real time in both versions.
export const REAL_TIME = ["art-gap", "art-flow"];
export const ART_PACE = { "art-sig": 1.125, "art-change": 0.75, "art-wing": 0.375 };
export const CAPTIONS = [
  ["RaceIQ. <em>Sim racing telemetry.</em>", 4.25, 6.5, "b"], ["Your lap, reconstructed.", 6.65, 9.1, "b"], ["The numbers<br>behind the slide.", 9.35, 14.1, "b"], ["Click a detected insight. <em>See it.</em>", 18.5, 22.3, "b"],
  ["Watch the suspension work.", 22.6, 26.4, "b"], ["All your racing in one place.", 26.74, 30.44, "b"], ["See the better line.", 30.81, 34.51, "b"], ["Check any moment of any session.", 34.86, 38.61, "b"],
  ["Compare two laps. <em>Find the time.</em>", 39, 43.7, "b"], ["0.4 seconds, <em>lost in this corner.</em>", 44, 48.8, "b"], ["Ask your AI coach out loud.", 49.1, 52, "t"], ["Your AI coach answers out loud.", 52.6, 54.6, "b"], ["Click a corner. <em>See it on track.</em>", 55, 59, "b"],
  ["AI suggests. <em>You apply.</em>", 60.9, 64.1, "b"], ["Softer front bar. <em>More front grip.</em>", 64.5, 68.2, "b"], ["Change it. <em>Drive it.</em>", 68.5, 71.3, "b"], ["More wing. <em>More rear grip.</em>", 71.55, 77.37, "b"],
  ["Overlays while you race.", 82.1, 85.5, "c"], ["Know every corner of the track.", 88.89, 92.64, "b"], ["See your pace improve.", 93, 96.75, "b"], ["Know your driving style.", 97.07, 100.82, "t"], ["Your history with each car.", 101.18, 104.93, "b"], ["Throttle in <em class=\"go\">green</em>. Brakes in <em class=\"stop\">red</em>.", 105.4, 112.6, "b"],
].map(([text, a, b, place]) => [text, inside(a), inside(b), place]);
export const SHADES = [
  [4.08, 14.28, "b"], [18.36, 38.7, "b"], [43.9, 48.9, "b"], [48.96, 52.2, "t"], [52.5, 59.1, "b"], [68.5, 77.4, "b"], [81.9, 85.6, "b"], [88.74, 92.82, "b"], [96.9, 100.9, "t"], [100.98, 112.8, "b"],
].map(([a, b, place]) => [inside(a), inside(b), place]);

export const VOICES = [["driver", 49.627], ["answer", 52.513], ["caution", 78.97]].map(([id, at]) => [id, inside(at)]);
