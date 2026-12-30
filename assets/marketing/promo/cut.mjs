import { resolve } from "node:path";

export const redline = process.argv.includes("rl");
export const HERE = import.meta.dirname;
export const OUT = resolve(HERE, "../../../tmp/promo");
export const PROJECT = redline ? `${OUT}/redline` : OUT;

export const round = (x, digits = 3) => Number(x.toFixed(digits));
// Times are written for "Heart on Red"; cuts move to Redline's faster beat, footage keeps its filmed speed.
export const R = redline ? 0.4807 / 0.51 : 1;
// Redline's last drop comes eight beats later, so its finale runs longer and the end card lands on it.
// Its three big hits fall off the even beat grid, so those cuts use the time measured in the song. The starts of the
// setup and finale takes move with them because their footage has no spare length.
const HITS = redline ? { 38.76: 36.167, 63.24: 59.7, 81.6: 77.167, 105.06: 99.2, 114.24: 111.967 } : {};
const beat = t => HITS[t] ?? (redline && t >= 114.24 ? t + 4.08 : t) * R;
// The Redline film starts the song earlier than the short cut, so a run of quick app shots fits before the first drop.
// Each row is a stretch kept from the short cut: [from, to] there and [from, to] in the film. `quick` below fills the rest.
// The "You felt it" drawing keeps the song position it has in the short cut, so "RaceIQ found it" lands on the hit at 0:37.
const B = 0.4807, LATER = 21.54, FLOW = 77.301, ASK = FLOW + 7 * B, RESULT = ASK + 9.04, WING = RESULT + 5 * B, b = n => round(n * B), kept = (from, to) => [from, to, from + LATER, to + LATER], seg = redline ? [
  [0, 3.846, 0, b(8)], [3.846, 8.653, b(8), b(20)], [8.653, 13.46, b(64), 13.46 + LATER], [13.46, 17.305, 13.46 + LATER, b(82)],
  kept(36.167, 55.761), [59.7, 69.702, ASK, RESULT], [69.702, 77.167, WING, 77.167 + LATER], kept(77.167, 83.642), kept(95.179, 116.4),
] : [];
export const SONG_FROM = 34.73;
/** Moves a short-cut time into the film: as the start of something, or as its end, which stays as close to the scene's end as it was. */
const at = t => { const s = seg.find(([a, b]) => t >= a - 0.002 && t < b - 0.002); return round(s ? s[2] + t - s[0] : t); };
const til = t => { const s = seg.find(([a, b]) => t > a + 0.002 && t <= b + 0.002); return round(!s ? t : s[1] - t < 0.4 ? s[3] - (s[1] - t) : s[2] + t - s[0]); };
export const END = redline ? Math.round((116.4 + LATER) * 30) / 30 : Math.round(beat(119.34) * 30) / 30;

// id, clip, start, end, skip into clip, speed, camera [time, x, y, scale, ease], fade-in, anchor y
const shots = [
["dv", "dive", 4.08, 9.18, 1.0, 1, [[4.08, 0.5, 0.5, 1], [9.18, 0.5, 0.5, 1]], 0, 540],
["spn", "sp", 9.18, 14.28, 0.3, 1, [[9.18, 0.5, 0.5, 1]], 0, 540],
["data", "spd30", 9.18, 14.28, 0.3, 1, [[9.18, 0.5, 0.5, 1]], 0, 540],
["ins", "ins30", 18.36, 23.46, 0.3, 1, [[18.36, 0.83, 0.62, 2], [19.9, 0.83, 0.62, 2.05], [20.8, 0.42, 0.55, 1.3, "power2.inOut"], [23.46, 0.42, 0.55, 1.34]], 0, 540],
["sus", "sus30", 23.46, 27.54, 0.3, 1, [[23.46, 0.52, 0.58, 1.18], [27.54, 0.52, 0.58, 1.22]], 0, 540],
["ol", "ol30", 27.54, 32.64, 0.2, 1, [[27.54, 0.5, 0.5, 1.04], [32.64, 0.5, 0.5, 1.1]], 0, 540],
["ses", "cons30", 32.64, 38.76, 0.2, 1, [[32.64, 0.4, 0.3, 1.5], [33.9, 0.42, 0.3, 1.5], [35.3, 0.5, 0.62, 1.2, "power2.inOut"], [38.76, 0.5, 0.62, 1.24]], 0, 540],
["gp", "gap", 38.76, 48.96, 0.1333, 1, [[38.76, 0.5, 0.5, 1], [48.96, 0.5, 0.5, 1]], 0, 540],
["voice", "voice30", 48.96, 59.16, 0, 1, [[48.96, 0.8, 0.78, 2.3], [51.45, 0.8, 0.78, 2.3], [51.95, 0.8, 0.595, 1.15, "power3.inOut"], [59.16, 0.8, 0.595, 1.15]], 0, 540],
["trk", "track30", 59.16, 63.24, 0.2, 1, [[59.16, 0.24, 0.45, 1.55], [60.2, 0.24, 0.47, 1.55], [61.6, 0.66, 0.58, 1.45, "power2.inOut"], [63.24, 0.66, 0.6, 1.48]], 0, 540],
["set", "setup", 63.24, 81.6, 0, 1, [[63.24, 0.5, 0.5, 1], [81.6, 0.5, 0.5, 1]], 0, 540],
["ovl", "rl", 81.6, 88.74, 0.1, 1, [[81.6, 0.5, 0.5, 1], [88.74, 0.5, 0.5, 1]], 0, 540],
["home", "home30", 88.74, 91.8, 0.2, 1, [[88.74, 0.46, 0.36, 1.4], [89.3, 0.47, 0.36, 1.4], [90.1, 0.5, 0.5, 1, "power2.inOut"], [91.8, 0.5, 0.5, 1]], 0, 540],
["pace", "pace30", 91.8, 95.37, 0.2, 1, [[91.8, 0.5, 0.36, 1.5], [92.9, 0.51, 0.36, 1.5], [93.75, 0.5, 0.52, 1.04, "power2.inOut"], [95.37, 0.5, 0.52, 1.04]], 0, 540],
["d1", "drv30", 95.37, 98.43, 0.2, 1, [[95.37, 0.36, 0.45, 1.35], [96.7, 0.36, 0.45, 1.35], [97.7, 0.6, 0.5, 1.24, "power2.inOut"], [98.43, 0.6, 0.5, 1.26]], 0, 540],
["car", "car30", 98.43, 100.98, 0.2, 1, [[98.43, 0.5, 0.5, 1], [100.98, 0.5, 0.5, 1]], 0, 540],
["fin", "fh", 105.06, 114.24, 0.1, 1, [[105.06, 0.5, 0.5, 1], [114.24, 0.5, 0.5, 1]], 0, 540]];

const cuts = [...new Set([0, ...shots.flatMap(([, , a, b]) => [a, b]), 67.32, 70.38, 73.95, 76.5, 119.34])].sort((a, b) => a - b);
/** A moment inside a shot: real seconds after its first frame, held back from the next cut if the shot got shorter. */
const inside = t => {
  if (cuts.includes(t)) return round(beat(t));
  const i = cuts.findIndex(c => c > t);
  return round(Math.min(beat(cuts[i - 1]) + t - cuts[i - 1], beat(cuts[i]) - Math.min(0.15, cuts[i] - t)));
};
const REDLINE_TAKES = { fh: "fhp", setup: "setupl" };
const still = (a, b) => [[a, 0.5, 0.5, 1], [b, 0.5, 0.5, 1]];
const OVERLAYS = round(77.167 + LATER), PAST = 83.642 + LATER, GAP = round(36.167 + LATER), past = n => round(PAST + n * B);
// The whole page without the app's sidebar, held still. Neighbouring shots never use the same camera treatment, and only one page has a slow push.
const PAGE = [[0, 0.517, 0.4, 1.06]];
// App shots of the Redline film: id, clip, start, end, seconds skipped, camera keys in seconds after the cut, caption.
const quick = redline ? [
["home", "home32", b(20), b(26), 0.07, [[0, 0.42, 0.14, 1.7], [0.72, 0.42, 0.14, 1.7], [1.2, 0.517, 0.4, 1.06, "power3.inOut"]], "All your sims. <em>One dashboard.</em>"],
["deb", "deb32", b(26), b(32), 0.07, PAGE, "Your session, <em>debriefed.</em>"],
["cch", "coach36", b(32), b(38), 0.07, [[0, 0.36, 0.45, 1.4], [1.2, 0.36, 0.45, 1.4], [1.62, 0.7, 0.55, 1.4, "power3.inOut"]], "Where to brake. <em>When to accelerate.</em>"],
["trk", "track36", b(38), b(44), 0.07, PAGE, "Corner-by-corner track guides."],
["edit", "edit30", b(44), b(50), 1.48, [[0, 0.517, 0.4, 1.06], [2.88, 0.6, 0.4, 1.2, "sine.inOut"]], "Edit your setup. <em>See what it moves.</em>"],
["cmps", "cmp32", b(50), b(56), 0.07, PAGE, "See where the gap grew."],
["any", "any31", b(56), b(64), 4, [[0, 0.5, 0.5, 1]], "Replay any lap. <em>From any angle.</em>"],
["ins", "ins30", b(82), b(91), 0.9, [[0, 0.83, 0.62, 1.7], [0.96, 0.83, 0.62, 1.7], [1.44, 0.42, 0.55, 1.2, "power3.inOut"]], "Click a detected insight. <em>See it.</em>"],
["sus", "sus30", b(91), b(98), 0.3, [[0, 0.52, 0.58, 1.18]], "Watch the suspension work."],
["ol", "ol30", b(98), b(104), 1.8, [[0, 0.5, 0.5, 1.04]], "See the better line."],
["slist", "sess32", b(104), b(110), 0.07, [[0, 0.3, 0.6, 1.5], [0.72, 0.3, 0.6, 1.5], [1.14, 0.7, 0.45, 1.5, "power3.inOut"]], "Every session, saved."],
["ses", "cons36", b(110), GAP, 0, [[0, 0.52, 0.27, 1.5], [1.95, 0.52, 0.27, 1.5], [2.37, 0.3, 0.77, 2, "power3.inOut"]], "Analyse your whole session."],
["goal", "new33", FLOW, round(FLOW + 4 * B), 0.07, [[0, 0.5, 0.48, 1.35]], "Start an experiment."],
["base", "base33", round(FLOW + 4 * B), round(ASK), 0.07, [[0, 0.4, 0.4, 1.4]], "Set your baseline."],
["set", "setupl", round(ASK), round(RESULT), 0, [[0, 0.5, 0.5, 1]], null],
["res", "res33", round(RESULT), round(WING), 0.07, [[0, 0.4, 0.4, 1.4]], "See what each change gained."],
["set2", "setupl", round(WING), OVERLAYS, 10.002, [[0, 0.5, 0.5, 1]], null],
["tlist", "tl36", past(0), past(6), 0.07, PAGE, "Every track you drive."],
["pace", "pace32", past(6), past(12), 0.07, [[0, 0.3, 0.36, 1.5], [1.92, 0.68, 0.36, 1.5, "power1.inOut"]], "Track your pace and consistency."],
["d1", "drv32", past(12), past(18), 0.07, [[0, 0.24, 0.42, 1.8], [0.96, 0.24, 0.42, 1.8], [1.4, 0.517, 0.4, 1.06, "power3.inOut"]], "Your driving. <em>Scored.</em>"],
["car", "car32", past(18), past(24), 0.07, PAGE, "Your history with each car."],
] : [];
const quickShots = quick.map(([id, clip, from, to, skip, keys]) => {
  const held = keys.at(-1).slice(1, 4);
  return [id, clip, from, to, skip, 1, [...keys.map(([t, ...key]) => [round(from + t), ...key]), [to, ...held]], 0, 540];
});
const replaced = new Set(quick.map(([id]) => id));
// A two-view page keeps one caption across both views.
const quickCaptions = quick.flatMap(([, , from, to, , , text], i) => text ? [[text, round(from + 0.12), round((quick[i + 1]?.[6] === "" ? quick[i + 1][3] : to) - 0.1), "b"]] : []);
export const SHOTS = [...shots.filter(([id]) => !replaced.has(id)).map(([id, clip, a, b, skip, speed, cam, fade, anchor]) => [id, (redline && REDLINE_TAKES[clip]) || clip, at(beat(a)), til(beat(b)), skip, speed, cam.map(([t, ...key]) => [t === b ? til(beat(b)) : at(inside(t)), ...key]), fade, anchor]), ...quickShots].sort((x, y) => x[2] - y[2]);
// How a shot comes in when it is not a hard cut. "grow" opens out of something in the shot before it ([x, y, width, height] on screen),
// "sweep" follows a playhead across the frame, "push" slides both screens along. Each starts on the beat; the shot before keeps running underneath.
export const JOINS = redline ? {
  home: { kind: "push", x: 0, y: 1, time: 0.3 }, sus: { kind: "grow", from: [1635, 905, 285, 90], time: 0.45 }, slist: { kind: "push", x: 0, y: 1, time: 0.3 }, tlist: { kind: "push", x: 0, y: 1, time: 0.3 },
} : {
  sus: { kind: "grow", from: [1635, 905, 285, 90], time: 0.55 }, ol: { kind: "push", x: 1, y: 0, time: 0.5 }, ses: { kind: "sweep", time: 0.6 },
  trk: { kind: "grow", from: [181, 52, 499, 315], time: 0.55 }, home: { kind: "push", x: 0, y: 1, time: 0.5 }, pace: { kind: "push", x: 1, y: 0, time: 0.5 }, d1: { kind: "push", x: 0, y: 1, time: 0.5 }, car: { kind: "push", x: 1, y: 0, time: 0.5 },
};
export const shotEnd = shot => {
  const next = SHOTS[SHOTS.indexOf(shot) + 1], join = JOINS[next?.[0]];
  if (join) return round(shot[3] + join.time + 0.07);
  return round(shot[3] + (next?.[7] && Math.abs(next[2] - shot[3]) < 0.01 ? next[7] + 0.07 : 0));
};

// The app's data panel beside the slide: the car keeps its size while the panel slides in, then grows.
// "left" and "width" locate the panel in the filmed app page; stops are [time, panel width on screen, first page row shown].
export const SPLIT = { car: "spn", panel: "data", left: 1300, width: 576, slide: [at(inside(9.7)), at(inside(10.4))], grow: [at(inside(11.3)), at(inside(11.8))], from: [620, 235], to: [960, 400] };

export const OVERLAYS_AT = at(beat(81.6)), OVERLAYS_END = til(beat(88.74));
// id, seconds after OVERLAYS_AT, x, y, width
const widgets = [["radar",.51,740,240,440],["brakepoints",1.02,40,40,500],["delta",1.53,680,40,560],["standings",2.04,40,258,460],["trackzoom",2.55,1540,40,340],["pitwindow",3.06,1560,404,320],["damage",3.57,1500,714,380],["tiregauges",4.08,40,711,460],["segments",4.59,720,128,480],["inputs",5.10,720,845,480]];
export const WIDGETS = widgets.map(([id, delay, x, y, w]) => [id, round(OVERLAYS_AT + delay * R), x, y, w]);
export const WIDGET_SIZE = {"pitwindow":[1680,1440],"segments":[2560,480],"damage":[1680,1440],"trackzoom":[1680,1680],"brakepoints":[2148,834],"tiregauges":[2100,1500],"timing":[2560,480],"delta":[2560,320],"standings":[1680,1120],"tires":[1680,1488],"radar":[1200,1200],"relative":[1680,544],"driving":[2560,800],"inputs":[2560,1040]};

// section id, start, end, fade-in, fade-out
export const ART = [
  ["art-open", 0, 4.08, 0, 0], ["art-sig", 14.28, 18.36, 0, 0], ["art-gap", 38.76, 48.96, 0, 0], ["art-ask", 63.24, 67.32, 0, 0], ["art-change", 67.32, 70.38, 0, 0.3], ["art-wing", 73.95, 76.5, 0.2, 0.3], ["art-flow", 100.98, 105.06, 0, 0], ["art-end", 114.24, 119.34, 0, 0],
].map(([id, a, b, fadeIn, fadeOut]) => [id, at(beat(a)), id === "art-end" ? END : til(beat(b)), fadeIn, fadeOut]);
// The finale's field of laps draws over the F1 shot and hands its lines to the logo on the hit. The filmed camera runs on a 9.6 second clock, however long the take.
// The finale take starts under the Race Engineer drawing, this long before the camera pulls out.
const FINALE_LEAD = redline ? 2.579 : 0;
const fin = SHOTS.find(s => s[0] === "fin"), TAKE = redline ? 12.9 : 9.6;
fin[2] = round(fin[2] - FINALE_LEAD);
fin[6][0][0] = fin[2];
export const LAPS = { take: TAKE, rate: 9.6 / TAKE, clip: fin[2] + FINALE_LEAD - fin[4], from: round(fin[2] + FINALE_LEAD - fin[4] + 2.85 * TAKE / 9.6), hit: fin[3], end: round(fin[3] + 0.3) };
// How much faster than drawn an illustration plays.
// These follow footage or a voice, so they keep real time in both versions.
export const REAL_TIME = ["art-gap", "art-flow"];
export const ART_PACE = { "art-sig": 1.125, "art-ask": 1.25, "art-change": 1, "art-wing": 0.5 };
// Effects of the Redline film, each on a music hit and none used more than three times.
// lifts: a real piece of the page comes forward while the rest dims: shot id, [x, y, w, h] in the 1920x1080 clip, seconds after the cut, seconds held, scale, shift [x, y].
// streaks: racing lines fly up with a chapter's push. impacts: light and a short punch on the shot. widgets: overlays land with a lit edge.
export const FX = redline ? {
  lifts: [["cmps", [84, 168, 670, 226], 0.24, 0.72, 1.4, [50, 40]], ["res", [503, 368, 590, 88], 1.2, 9, 1.4, [0, 30]]],
  streaks: ["home", "slist", "tlist"],
  impacts: [["any", 50, 60], ["ovl", 50, 45]],
  echo: 133.507,
  widgets: true,
} : { lifts: [], streaks: [], impacts: [], echo: null, widgets: false };
export const CAPTIONS = [
  ["RaceIQ. <em>Sim racing telemetry.</em>", 4.25, 6.5, "b"], ["Your lap, reconstructed.", 6.65, 9.1, "b"], ["The numbers<br>behind the slide.", 9.35, 14.1, "b"], ["Click a detected insight. <em>See it.</em>", 18.5, 23.3, "b"],
  ["Watch the suspension work.", 23.6, 27.4, "b"], ["See the better line.", 27.75, 32.5, "b"], ["Analyse your whole session.", 32.82, 35.55, "b"], ["See where your laps differ.", 35.75, 38.61, "b"],
  ["Compare two laps. <em>Find the time.</em>", 39, 43.7, "b"], ["0.4 seconds, <em>lost in this corner.</em>", 44, 48.8, "b"], ["Ask your AI coach out loud.", 49.1, 51.5, "t"], ["Checks your data.<br><em>Answers out loud.</em>", 51.9, 54.6, "b"], ["Click a corner.<br><em>See it on track.</em>", 55, 59, "b"],
  ["Corner-by-corner track guides.", 59.4, 63.09, "b"], ["AI suggests. <em>You apply.</em>", 64.63, 67.18, "b"], ["Softer front bar. <em>More front grip.</em>", 67.48, 70.23, "b"], ["Change it. <em>Drive it.</em>", 70.68, 73.78, "b"], ["More wing. <em>More rear grip.</em>", 74.08, 81.45, "b"],
  ["Overlays while you race.", 82.1, 85.5, "c"], ["All your sims. <em>One dashboard.</em>", 88.91, 91.65, "b"], ["Track your pace and consistency.", 91.98, 95.25, "b"], ["Your driving. <em>Scored.</em>", 95.54, 97.3, "b"], ["Your history with each car.", 98.58, 100.87, "b"], ["Throttle in <em class=\"go\">green</em>. Brakes in <em class=\"stop\">red</em>.", 105.4, 108.5, "b"], ["Every lap you drive. <em>In one place.</em>", 108.9, 112.1, "b"],
].map(([text, a, b, place]) => [text, inside(a), inside(b), place]).filter(([, a]) => !redline || seg.some(s => a >= s[0] - 0.002 && a < s[1] - 0.002))
  .map(([text, a, b, place]) => [text, at(a), til(b), place]).concat(quickCaptions).sort((x, y) => x[1] - y[1]);
export const SHADES = [
  [4.08, 14.28, "b"], [18.36, 38.7, "b"], [43.9, 48.9, "b"], [48.96, 51.7, "t"], [51.85, 63.1, "b"], [70.58, 81.48, "b"], [81.9, 85.6, "b"], [88.74, 100.9, "b"], [105.2, 112.8, "b"],
].map(([a, b, place]) => [inside(a), inside(b), place]).flatMap(([a, b, place]) => redline
  ? seg.filter(s => s[0] < b - 0.05 && s[1] > a + 0.05).map(s => [at(Math.max(a, s[0])), til(Math.min(b, s[1])), place]) : [[a, b, place]])
  .concat(quick.map(([, , from, to]) => [from, to, "b"])).sort((x, y) => x[0] - y[0]);

// Video compression rounds the faint tint of the app's dark cards (#131415) towards green; near-greys become exact greys.
export const NEUTRAL_GREYS = "format=yuv420p,lutyuv=u='if(lt(abs(val-128),3),128,val)':v='if(lt(abs(val-128),3),128,val)'";

export const VOICES = [["driver", 49.627], ["answer", 52.513], ["engineer", 102.43]].map(([id, t]) => [id, at(inside(t))]);
