import { resolve } from "node:path";

export const redline = process.argv.includes("rl");
export const HERE = import.meta.dirname;
export const OUT = resolve(HERE, "../../../tmp/promo");
export const PROJECT = redline ? `${OUT}/redline` : OUT;

export const round = (x, digits = 3) => Number(x.toFixed(digits));
// Times are written for "Heart on Red"; Redline's faster beat shrinks them all by this ratio.
export const R = redline ? 0.4807 / 0.51 : 1;
export const END = Math.round(108.03 * R * 30) / 30;

const cuts = redline ? [0, 1.27, 2.55, 3.84, 5.44] : [0, 1.54, 2.9, 4.25, 5.61];
const compareClips = ["cq1", "cq2", "cq4", "cq5", "cq6"], filmedFrom = [0, 0.8, 2.5, 3.8, 5.1];
const compareCuts = [...cuts.map(c => 25.5 + c / R), 32.64];
// cq clips were filmed in real time against the song, so speed R cancels the /R above.
const compare = cuts.map((c, k) => {
  const a = compareCuts[k], b = compareCuts[k + 1];
  return [`c${k + 1}`, compareClips[k], a, b, round(c - filmedFrom[k]), R, [[a, 0.5, 0.56, 1.12], [a + 0.25, 0.5, 0.56, 1, "power3.out"], [b, 0.5, 0.56, 1.04, "sine.inOut"]], 0, 540];
});

// id, clip, start, end, skip into clip, speed, camera [time, x, y, scale, ease], fade-in, anchor y
const shots = [["r1","h7",4.08,6.63,0.6,1,[[4.08,0.5,0.5,1.14],[6.63,0.5,0.5,1.0,"sine.inOut"]],0,540],
["r2","s7",6.63,9.18,0,1,[[6.63,0.5,0.5,1.16],[9.18,0.5,0.5,1.02,"sine.inOut"]],0.6,540],
["sus","susE",9.18,11.73,0.5,1,[[9.18,0.5,0.5,1.0],[11.73,0.5,0.5,1.02,"sine.inOut"]],0.2,540],
["data","dspinM",11.73,14.28,0.6,1.1,[[11.73,0.5,0.5,1.0],[14.28,0.5,0.5,1.02,"sine.inOut"]],0,540],
["ins","ins97",20.4,25.5,0.1,1.2,[[20.4,0.5,0.5,1.0],[20.78,0.5,0.5,1.0],[21.95,0.66,0.45,1.3,"power2.inOut"],[25.5,0.66,0.45,1.34]],0,540],
...compare,
["voice","voice96",35.7,43.35,0,1,[[35.7,0.5,0.5,1.0],[36.14,0.5,0.5,1.0],[37.04,0.81,0.8,2.0,"power2.inOut"],[39.04,0.81,0.78,2.1],[39.84,0.81,0.38,2.1,"power2.inOut"],[41.34,0.81,0.38,2.16],[42.24,0.44,0.47,1.18,"power2.inOut"],[43.35,0.43,0.47,1.24]],0.2,540],
["e1","rc3",43.35,45.9,0.1,1,[[43.35,0.5,0.5,1.0],[43.74,0.5,0.5,1.0],[44.74,0.53,0.36,1.35,"power2.inOut"],[45.9,0.53,0.36,1.37]],0,540],
["xa","apply1",45.9,49.98,0.6,1.42,[[45.9,0.5,0.5,1.0],[46.11,0.5,0.5,1.0],[46.75,0.86,0.5,2.0,"power2.inOut"],[47.92,0.86,0.5,2.05],[48.32,0.86,0.72,2.05,"power2.inOut"],[48.64,0.86,0.72,2.05],[49.15,0.35,0.36,1.38,"power2.inOut"],[49.98,0.35,0.36,1.42]],0.2,540],
["x1","y1",53.04,54.57,0,1,[[53.04,0.5,0.5,1.2],[54.57,0.5,0.5,1.05]],0,540],
["xb","apply2",54.57,56.1,0,1,[[54.57,0.35,0.4,1.36],[56.1,0.35,0.42,1.42]],0.2,440],
["xc","apply2",56.1,58.14,3.0,1.2,[[56.1,0.86,0.55,1.8],[56.89,0.86,0.6,1.9],[58.14,0.86,0.62,2.05,"sine.inOut"]],0.2,540],
["ovl","f1",61.2,68.34,0,1,[[61.2,0.5,0.5,1.15],[62.16,0.5,0.5,1.02,"power2.out"],[68.34,0.5,0.5,1.0,"sine.inOut"]],0,540],
["ses","sess97",68.34,75.48,0.4,1.3,[[68.34,0.5,0.5,1.12],[70.5,0.5,0.5,1.0,"power2.inOut"],[75.48,0.52,0.48,1.08,"sine.inOut"]],0,540],
["home","home96",78.54,81.6,0.1,1.3,[[78.54,0.5,0.5,1.0],[81.6,0.5,0.5,1.05,"sine.inOut"]],0.2,440],
["tl","tlist96",81.6,83.64,0.95,1,[[81.6,0.5,0.5,1.0],[82.42,0.5,0.5,1.0],[83.64,0.55,0.45,1.3,"power2.inOut"]],0.2,440],
["trk","track96",83.64,84.66,0.3,1,[[83.64,0.5,0.5,1.0],[84.66,0.42,0.5,1.15,"sine.inOut"]],0.2,440],
["pace","pace96",84.66,88.23,0.35,1.15,[[84.66,0.5,0.5,1.0],[85.47,0.5,0.5,1.0],[86.77,0.39,0.39,1.28,"power2.inOut"],[88.23,0.39,0.38,1.32]],0.2,440],
["d1","drv80",88.23,91.29,0.1,1.5,[[88.23,0.5,0.5,1.0],[89.71,0.5,0.5,1.0],[91.29,0.5,0.55,1.2,"sine.inOut"]],0.2,440],
["car","car96",94.35,96.39,0.1,1,[[94.35,0.5,0.5,1.0],[96.39,0.5,0.5,1.12,"sine.inOut"]],0,440],
["z1","n1",96.39,97.92,0,1,[[96.39,0.5,0.5,1.0],[97.92,0.5,0.5,1.14]],0,540],
["z2","n8",97.92,99.45,0,1,[[97.92,0.5,0.5,1.2],[99.45,0.5,0.5,1.02]],0,540],
["z3","n7",99.45,100.98,0,1,[[99.45,0.45,0.5,1.02],[100.98,0.45,0.5,1.2]],0,540],
["z4","n9",100.98,102.51,0,1,[[100.98,0.5,0.52,1.0],[101.75,0.5,0.52,1.2],[102.51,0.5,0.52,2.6,"power2.in"]],0,540]];
export const SHOTS = shots.map(([id, clip, a, b, skip, speed, cam, fade, anchor]) => [id, clip, round(a * R), round(b * R), skip, speed / R, cam.map(([t, ...c]) => [round(t * R), ...c]), fade, anchor]);
export const shotEnd = shot => {
  const next = SHOTS[SHOTS.indexOf(shot) + 1];
  return round(shot[3] + (next?.[7] && Math.abs(next[2] - shot[3]) < 0.01 ? next[7] + 0.07 : 0));
};

export const OVERLAYS_AT = 61.2 * R, OVERLAYS_END = 68.34 * R;
// id, seconds after OVERLAYS_AT, x, y, width
const widgets = [["radar",.51,740,240,440],["brakepoints",1.02,40,40,500],["delta",1.53,680,40,560],["standings",2.04,40,258,460],["trackzoom",2.55,1540,40,340],["pitwindow",3.06,1560,404,320],["damage",3.57,1500,714,380],["tiregauges",4.08,40,711,460],["segments",4.59,720,742,480],["inputs",5.10,720,845,480]];
export const WIDGETS = widgets.map(([id, delay, x, y, w]) => [id, round(OVERLAYS_AT + delay * R), x, y, w]);
export const WIDGET_SIZE = {"pitwindow":[1680,1440],"segments":[2560,480],"damage":[1680,1440],"trackzoom":[1680,1680],"brakepoints":[2148,834],"tiregauges":[2100,1500],"timing":[2560,480],"delta":[2560,320],"standings":[1680,1120],"tires":[1680,1488],"radar":[1200,1200],"relative":[1680,544],"driving":[2560,800],"inputs":[2560,1040]};

// section id, start, end, fade-in, fade-out
export const ART = [
  ["art-open", 0, 4.08, 0, 0],
  ["art-sig", 14.28, 20.4, 0, 0],
  ["art-gap", 32.64, 35.7, 0, 0],
  ["art-change", 49.98, 53.04, 0.2, 0],
  ["art-flow", 58.14, 61.2, 0.3, 0],
  ["art-laps", 75.48, 78.54, 0, 0],
  ["art-trend", 91.29, 94.35, 0, 0],
  ["art-end", 102.51, 108.03, 0, 0],
].map(([id, a, b, fadeIn, fadeOut]) => [id, round(a * R), id === "art-end" ? END : round(b * R), fadeIn, fadeOut]);
export const CAPTIONS = [
  ["Your lap, rebuilt in 3D.", 4.2, 6.45, "b"], ["Every bump. Every slide.", 6.85, 9.0, "b"], ["Watch the suspension work.", 9.35, 11.55, "b"], ["The numbers behind the slide.", 11.9, 14.15, "b"],
  ["See the mistake.", 20.6, 23.6, "b"], ["Sheene corner. <em>Two laps.</em>", 25.6, compareCuts[2] - 0.05, "t"], ["Same spot. Different speed.", compareCuts[2] + 0.05, 32.4, "t"],
  ["0.4 seconds. <em>17 metres.</em>", 32.8, 35.6, "b"],
  ["Ask how to fix it.", 35.8, 36.5, "t"], ["“How do I get that time back?”", 36.55, 38.94, "t"], ["It answers out loud.", 39.39, 41.19, "b"], ["One click to the corner.", 41.59, 43.24, "b"], ["Your optimal line, on track.", 43.54, 45.74, "b"],
  ["Change one thing.", 46.6, 48.4, "b"], ["One change. <em>More front grip.</em>", 50.2, 52.9, "b"], ["Drive it.", 53.12, 54.45, "b"], ["Did it work? <em>Ask the data.</em>", 54.7, 57.0, "b"],
  ["Now go race.", 61.7, 63.8, "c"], ["Every session, analysed.", 68.5, 70.4, "b"], ["Lap after lap. Line by line.", 70.5, 72.6, "b"], ["Every lap teaches the next.", 75.65, 78.4, "b"],
  ["All your racing in one place.", 78.72, 81.42, "b"], ["Every track you drive.", 81.77, 84.5, "b"], ["Watch the gap close.", 84.81, 86.17, "b"], ["See yourself getting faster.", 86.32, 88.07, "b"], ["Know your driving.", 88.41, 91.16, "b"],
  ["Every track.", 91.47, 94.12, "b"], ["Every car.", 94.51, 96.31, "b"], ["Every lap, in 3D.", 96.6, 100.8, "b"],
].map(([text, a, b, place]) => [text, round(a * R), round(b * R), place]);
export const SHADES = [
  [4.08, 14.28, "b"], [20.4, 23.75, "b"], [25.5, 32.64, "t"], [35.7, 39.14, "t"], [39.14, 45.9, "b"], [46.5, 48.5, "b"], [53.04, 57.1, "b"],
  [61.2, 63.9, "b"], [68.34, 72.8, "b"], [78.54, 91.29, "b"], [94.35, 100.9, "b"],
].map(([a, b, place]) => [round(a * R), round(b * R), place]);

export const VOICES = [["driver", 36.367], ["answer", 39.253], ["caution", 59.59]].map(([id, at]) => [id, at * R]);
export const VOCALS_OUT = [35.14 * R + 0.9, 45.9 * R - 0.9];
