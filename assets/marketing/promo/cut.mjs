import { resolve } from "node:path";

export const redline = process.argv.includes("rl");
export const HERE = import.meta.dirname;
export const OUT = resolve(HERE, "../../../tmp/promo");
export const PROJECT = redline ? `${OUT}/redline` : OUT;

export const round = (x, digits = 3) => Number(x.toFixed(digits));
// Times are written for "Heart on Red"; Redline's faster beat shrinks them all by this ratio.
export const R = redline ? 0.4807 / 0.51 : 1;
export const END = Math.round(119.34 * R * 30) / 30;

// id, clip, start, end, skip into clip, speed, camera [time, x, y, scale, ease], fade-in, anchor y
const shots = [
["dv", "dive", 4.08, 11.22, 0.1, 1, [[4.08, 0.5, 0.5, 1], [11.22, 0.5, 0.5, 1]], 0, 540],
["spn", "sp", 11.22, 14.28, 0.2, 1, [[11.22, 0.5, 0.5, 1], [14.28, 0.5, 0.5, 1]], 0, 540],
["data", "dspinM", 14.28, 17.34, 0.4, 1, [[14.28, 0.86, 0.34, 2.5], [17.34, 0.86, 0.56, 2.5, "sine.inOut"]], 0, 540],
["ins", "ins97", 17.34, 21.42, 0.3, 1, [[17.34, 0.86, 0.5, 1.9], [18.7, 0.86, 0.5, 1.95], [19.5, 0.42, 0.48, 1.25, "power2.inOut"], [21.42, 0.42, 0.48, 1.3]], 0, 540],
["sus", "susE", 21.42, 25.5, 0.5, 1, [[21.42, 0.6, 0.42, 1.12], [25.5, 0.6, 0.42, 1.16]], 0, 540],
["ses", "sess97", 25.5, 29.58, 3.3, 1.35, [[25.5, 0.5, 0.42, 1.5], [29.58, 0.62, 0.46, 1.6, "sine.inOut"]], 0, 540],
["trk", "track96", 29.58, 33.66, 0.05, 0.34, [[29.58, 0.17, 0.42, 1.9], [33.66, 0.22, 0.56, 2.0, "sine.inOut"]], 0, 540],
["d1", "drv80", 33.66, 38.76, 0.2, 0.36, [[33.66, 0.5, 0.6, 1.45], [38.76, 0.5, 0.6, 1.52, "sine.out"]], 0, 540],
["gp", "gap", 38.76, 48.96, 0.1333, 1, [[38.76, 0.5, 0.5, 1], [48.96, 0.5, 0.5, 1]], 0, 540],
["voice", "voice96", 48.96, 59.16, 0, 1, [[48.96, 0.84, 0.8, 2.4], [51.6, 0.84, 0.8, 2.45], [52.5, 0.84, 0.3, 2.45, "power2.inOut"], [59.16, 0.84, 0.3, 2.6]], 0, 540],
["ol", "ol", 59.16, 65.28, 0.2, 1, [[59.16, 0.41, 0.42, 1.22], [65.28, 0.41, 0.42, 1.22]], 0, 540],
["xa", "apply1", 65.28, 69.36, 1.3, 1.4, [[65.28, 0.86, 0.42, 2.4], [69.36, 0.86, 0.5, 2.4, "sine.inOut"]], 0, 540],
["xb", "apply2", 73.44, 77.52, 0.1, 0.9, [[73.44, 0.35, 0.35, 1.5], [74.2, 0.35, 0.35, 1.5], [75.2, 0.29, 0.66, 1.9, "power2.inOut"], [77.52, 0.29, 0.66, 1.95]], 0, 540],
["ovl", "rl", 81.6, 92.82, 0.1, 1, [[81.6, 0.5, 0.5, 1], [92.82, 0.5, 0.5, 1]], 0, 540],
["pace", "pace96", 92.82, 96.9, 0.3, 1.05, [[92.82, 0.2, 0.32, 2.0], [94.6, 0.3, 0.32, 2.0, "sine.inOut"], [95.6, 0.76, 0.32, 2.0, "power2.inOut"], [96.9, 0.76, 0.32, 2.05]], 0, 540],
["car", "car96", 96.9, 100.98, 0.75, 0.3, [[96.9, 0.26, 0.62, 1.6], [100.98, 0.48, 0.6, 1.4, "sine.inOut"]], 0, 540],
["home", "home96", 100.98, 105.06, 0.2, 1.05, [[100.98, 0.3, 0.2, 2.2], [102.2, 0.55, 0.2, 2.2, "sine.inOut"], [103.6, 0.5, 0.5, 1.0, "power2.inOut"], [105.06, 0.5, 0.5, 1.0]], 0, 540],
["fin", "fh", 105.06, 114.24, 0.1, 1, [[105.06, 0.5, 0.5, 1], [114.24, 0.5, 0.5, 1]], 0, 540]];
export const SHOTS = shots.map(([id, clip, a, b, skip, speed, cam, fade, anchor]) => [id, clip, round(a * R), round(b * R), skip, speed / R, cam.map(([t, ...c]) => [round(t * R), ...c]), fade, anchor]);
export const shotEnd = shot => {
  const next = SHOTS[SHOTS.indexOf(shot) + 1];
  return round(shot[3] + (next?.[7] && Math.abs(next[2] - shot[3]) < 0.01 ? next[7] + 0.07 : 0));
};

export const OVERLAYS_AT = 81.6 * R, OVERLAYS_END = 88.74 * R;
// id, seconds after OVERLAYS_AT, x, y, width
const widgets = [["brakepoints",1.02,40,40,620],["standings",2.55,40,330,560],["tiregauges",4.08,1420,40,460],["radar",5.10,1460,420,400]];
export const WIDGETS = widgets.map(([id, delay, x, y, w]) => [id, round(OVERLAYS_AT + delay * R), x, y, w]);
export const WIDGET_SIZE = {"pitwindow":[1680,1440],"segments":[2560,480],"damage":[1680,1440],"trackzoom":[1680,1680],"brakepoints":[2148,834],"tiregauges":[2100,1500],"timing":[2560,480],"delta":[2560,320],"standings":[1680,1120],"tires":[1680,1488],"radar":[1200,1200],"relative":[1680,544],"driving":[2560,800],"inputs":[2560,1040]};

// section id, start, end, fade-in, fade-out
export const ART = [
  ["art-open", 0, 4.08, 0, 0], ["art-gap", 38.76, 48.96, 0, 0], ["art-change", 69.36, 73.44, 0, 0], ["art-wing", 77.52, 81.6, 0, 0], ["art-engineer", 88.74, 92.82, 0, 0], ["art-end", 114.24, 119.34, 0, 0],
].map(([id, a, b, fadeIn, fadeOut]) => [id, round(a * R), id === "art-end" ? END : round(b * R), fadeIn, fadeOut]);
// How much faster than drawn an illustration plays.
export const ART_PACE = { "art-change": 0.75, "art-wing": 0.375 };
export const CAPTIONS = [
  ["RaceIQ. <em>Sim racing telemetry.</em>", 4.3, 7.1, "b"], ["Your lap, reconstructed.", 7.3, 11.1, "b"], ["The numbers behind the slide.", 11.7, 14.2, "b"], ["RaceIQ finds mistakes. <em>Click to see.</em>", 17.5, 21.3, "b"],
  ["Watch the suspension work.", 21.6, 25.4, "b"], ["Check any moment of any session.", 25.7, 29.45, "b"], ["Know every corner of the track.", 29.75, 33.5, "b"], ["Know your driving style.", 33.85, 38.6, "t"],
  ["Compare two laps. <em>Find the time.</em>", 39.0, 43.7, "b"], ["0.4 seconds, <em>lost in this corner.</em>", 44.0, 48.8, "b"], ["Ask your AI coach out loud.", 49.1, 52.0, "t"], ["It answers. <em>Click the corner to see it.</em>", 52.6, 59.0, "b"],
  ["Drive the target line.", 59.4, 65.1, "b"], ["AI suggests one setup change.", 65.5, 69.2, "t"], ["Softer front bar. <em>More front grip.</em>", 69.6, 73.3, "b"], ["Compare laps before and after.", 73.65, 77.4, "t"], ["Next: less wing, <em>less drag.</em>", 77.7, 81.45, "b"],
  ["Overlays while you race.", 82.1, 88.5, "c"], ["See your pace improve.", 93.0, 96.75, "b"], ["Your history with each car.", 97.1, 100.85, "b"], ["All your racing in one place.", 101.2, 104.9, "b"], ["Throttle in <em class=\"go\">green</em>. Brakes in <em class=\"stop\">red</em>.", 105.4, 112.6, "b"],
].map(([text, a, b, place]) => [text, round(a * R), round(b * R), place]);
export const SHADES = [
  [4.08, 14.28, "b"], [17.34, 33.6, "b"], [33.7, 38.7, "t"], [43.9, 48.9, "b"], [48.96, 52.2, "t"], [52.5, 65.2, "b"], [65.3, 69.3, "t"], [73.44, 77.5, "t"], [81.9, 88.6, "b"], [92.82, 112.8, "b"],
].map(([a, b, place]) => [round(a * R), round(b * R), place]);

export const VOICES = [["driver", 49.627], ["answer", 52.513], ["caution", 89.35]].map(([id, at]) => [id, at * R]);
export const VOCALS_OUT = [48.4 * R + 0.9, 58.5 * R - 0.9];
