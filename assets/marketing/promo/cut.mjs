import { resolve } from "node:path";

export const redline = process.argv.includes("rl");
export const HERE = import.meta.dirname;
export const OUT = resolve(HERE, "../../../tmp/promo");
export const PROJECT = redline ? `${OUT}/redline` : OUT;

export const round = (x, digits = 3) => Number(x.toFixed(digits));
// Times are written for "Heart on Red"; Redline's faster beat shrinks them all by this ratio.
export const R = redline ? 0.4807 / 0.51 : 1;
export const END = Math.round(107.52 * R * 30) / 30;

const cuts = redline ? [0, 1.27, 2.25, 3.04, 4.33, 5.61] : [0, 1.21, 2.06, 3.41, 4.44, 5.65];
const filmedFrom = [0, 0.8, 1.8, 2.6, 3.8, 5.1];
const compareCuts = [...cuts.map(c => 20.4 + c / R), 27.54];
// cq clips were filmed in real time against the song, so speed R cancels the /R above.
const compare = cuts.map((c, k) => {
  const a = compareCuts[k], b = compareCuts[k + 1];
  return [`c${k + 1}`, `cq${k + 1}`, a, b, round(c - filmedFrom[k]), R, [[a, 0.5, 0.56, 1.12], [a + 0.25, 0.5, 0.56, 1, "power3.out"], [b, 0.5, 0.56, 1.04, "sine.inOut"]], 0, 540];
});

// id, clip, start, end, skip into clip, speed, camera [time, x, y, scale, ease], fade-in, anchor y
const shots = [["h1","a1",0,1.02,0,1,[[0,.32,.47,2.7],[1.02,.31,.47,2.2]],0,540],
["h2","a2",1.02,2.04,0,1,[[1.02,.5,.42,1.7],[2.04,.5,.5,1.35]],0,540],
["h3","a3",2.04,3.06,0,1,[[2.04,.5,.5,1.15],[3.06,.52,.5,1.3]],0,540],
["r1","h7",3.06,5.61,.6,1,[[3.06,.5,.5,1.14],[5.61,.5,.5,1.0,"sine.inOut"]],0,540],
["r2","s7",5.61,8.67,0,1,[[5.61,.5,.5,1.16],[8.67,.5,.5,1.02,"sine.inOut"]],.6,540],
["sus","susE",8.67,11.22,.5,1,[[8.67,.5,.5,1.0],[11.22,.5,.5,1.02,"sine.inOut"]],.2,540],
["data","dspinM",11.22,13.26,.7,1.1,[[11.22,.5,.5,1.0],[13.26,.5,.5,1.02,"sine.inOut"]],0,540],
["h4","a4",13.26,14.28,0,1,[[13.26,.62,.58,1.3],[14.28,.64,.6,2.1,"power2.inOut"]],0,540],
...compare,
["ins","ins97",27.54,33.66,.1,1,[[27.54,.5,.5,1.0],[28.0,.5,.5,1.0],[29.4,.66,.45,1.3,"power2.inOut"],[33.66,.66,.45,1.34]],.2,540],
["voice","voice96",33.66,41.31,0,1,[[33.66,.5,.5,1.0],[34.1,.5,.5,1.0],[35.0,.81,.8,2.0,"power2.inOut"],[37.0,.81,.78,2.1],[37.8,.81,.38,2.1,"power2.inOut"],[39.3,.81,.38,2.16],[40.2,.44,.47,1.18,"power2.inOut"],[41.31,.43,.47,1.24]],.2,540],
["e1","rc3",41.31,43.86,.1,1,[[41.31,.5,.5,1.0],[41.7,.5,.5,1.0],[42.7,.53,.36,1.35,"power2.inOut"],[43.86,.53,.36,1.37]],0,540],
["xa","apply1",43.86,48.96,.6,1.15,[[43.86,.5,.5,1.0],[44.12,.5,.5,1.0],[44.92,.86,.5,2.0,"power2.inOut"],[46.38,.86,.5,2.05],[46.88,.86,.72,2.05,"power2.inOut"],[47.28,.86,.72,2.05],[47.92,.35,.36,1.38,"power2.inOut"],[48.96,.35,.36,1.42]],.2,540],
["x1","y1",48.96,50.49,0,1,[[48.96,.5,.5,1.2],[50.49,.5,.5,1.05]],0,540],
["xb","apply2",50.49,52.53,0,1,[[50.49,.35,.4,1.36],[52.53,.35,.42,1.42]],.2,440],
["xc","apply2",52.53,54.57,3.0,1.2,[[52.53,.86,.55,1.8],[53.32,.86,.6,1.9],[54.57,.86,.62,2.05,"sine.inOut"]],.2,540],
["x2","y2",54.57,56.1,0,1,[[54.57,.5,.5,1.25],[56.1,.5,.5,1.05]],0,540],
["deb", "deb80", 56.1, 58.14, 0, 1, [[56.1, 0.35, 0.5, 1.3], [58.14, 0.42, 0.48, 1.2, "sine.inOut"]], 0.2, 540],
["ses","sess97",58.14,65.28,.4,1.3,[[58.14,.5,.5,1.12],[60.3,.5,.5,1.0,"power2.inOut"],[65.28,.52,.48,1.08,"sine.inOut"]],.2,540],
["ovl","f1",68.34,74.46,0,1,[[68.34,.5,.5,1.15],[69.16,.5,.5,1.02,"power2.out"],[74.46,.5,.5,1.0,"sine.inOut"]],0,540],
["home","home96",74.46,77.52,.1,1.3,[[74.46,.5,.5,1.0],[77.52,.5,.5,1.05,"sine.inOut"]],.2,440],
["tl","tlist96",77.52,79.56,.95,1,[[77.52,.5,.5,1.0],[78.34,.5,.5,1.0],[79.56,.55,.45,1.3,"power2.inOut"]],.2,440],
["trk","track96",79.56,81.09,0,1,[[79.56,.5,.5,1.0],[81.09,.42,.5,1.15,"sine.inOut"]],.2,440],
["pace","pace96",81.09,84.66,.35,1.15,[[81.09,.5,.5,1.0],[81.9,.5,.5,1.0],[83.2,.39,.39,1.28,"power2.inOut"],[84.66,.39,.38,1.32]],.2,440],
["d1","drv80",84.66,87.72,.1,1.5,[[84.66,.5,.5,1.0],[86.14,.5,.5,1.0],[87.72,.5,.55,1.2,"sine.inOut"]],.2,440],
["car","car96",90.78,92.82,.1,1,[[90.78,.5,.5,1.0],[92.82,.5,.5,1.12,"sine.inOut"]],.2,440],
["z3","z3",92.82,94.35,0,1,[[92.82,.5,.55,1.25],[94.35,.5,.55,1.05]],0,540],
["z1","z1",94.35,95.88,0,1,[[94.35,.5,.5,1.05],[95.88,.5,.5,1.25]],0,540],
["z2","z2",95.88,97.41,0,1,[[95.88,.5,.5,1.25],[97.41,.5,.5,1.05]],0,540],
["z4","y4",97.41,98.94,0,1,[[97.41,.5,.5,1.0],[98.94,.5,.5,1.25]],0,540],
["z5","w3",98.94,100.98,.12,1.1,[[98.94,.5,.5,1.0],[100.98,.5,.5,1.12,"sine.inOut"]],0,540],
["z6","g4",100.98,102,0,.8,[[100.98,.5,.55,1.15],[102,.5,.6,2.6,"power2.in"]],0,540]];
export const SHOTS = shots.map(([id, clip, a, b, skip, speed, cam, fade, anchor]) => [id, clip, round(a * R), round(b * R), skip, speed / R, cam.map(([t, ...c]) => [round(t * R), ...c]), fade, anchor]);
export const shotEnd = shot => {
  const next = SHOTS[SHOTS.indexOf(shot) + 1];
  return round(shot[3] + (next?.[7] && Math.abs(next[2] - shot[3]) < 0.01 ? next[7] + 0.07 : 0));
};

export const OVERLAYS_AT = 68.34 * R, OVERLAYS_END = 74.46 * R;
// id, seconds after OVERLAYS_AT, x, y, width
const widgets = [["radar",.51,740,240,440],["brakepoints",1.02,40,40,500],["delta",1.53,680,40,560],["standings",2.04,40,258,460],["trackzoom",2.55,1540,40,340],["pitwindow",3.06,1560,404,320],["damage",3.57,1500,714,380],["tiregauges",4.08,40,711,460],["segments",4.59,720,742,480],["inputs",5.10,720,845,480]];
export const WIDGETS = widgets.map(([id, delay, x, y, w]) => [id, round(OVERLAYS_AT + delay * R), x, y, w]);
export const WIDGET_SIZE = {"pitwindow":[1680,1440],"segments":[2560,480],"damage":[1680,1440],"trackzoom":[1680,1680],"brakepoints":[2148,834],"tiregauges":[2100,1500],"timing":[2560,480],"delta":[2560,320],"standings":[1680,1120],"tires":[1680,1488],"radar":[1200,1200],"relative":[1680,544],"driving":[2560,800],"inputs":[2560,1040]};

// section id, start, end, fade-in, fade-out
export const ART = [
  ["art-sig", 14.28, 20.4, 0, 0],
  ["art-flow", 65.28, 68.34, 0.3, 0.3],
  ["art-trend", 87.72, 90.78, 0, 0],
  ["art-end", 102, 107.52, 0, 0],
].map(([id, a, b, fadeIn, fadeOut]) => [id, round(a * R), id === "art-end" ? END : round(b * R), fadeIn, fadeOut]);
export const CAPTIONS = [["Drive.",.05,1.02,"mid"],["Decode.",1.02,2.04,"mid"],["Repeat.",2.04,3.06,"mid"],
["Your lap, rebuilt in 3D.",3.2,5.4,"b"],["Every bump. Every slide.",5.95,8.5,"b"],["Watch the suspension work.",8.8,11.05,"b"],["The numbers behind the slide.",11.35,13.1,"b"],
["Half a second lost. <em>See where.</em>",20.55,compareCuts[3]-.05,"t"],["Same spot. Different speed.",compareCuts[3]+.05,27.3,"t"],["Click it. See it happen.",27.8,30.3,"b"],
["Just ask.",33.76,34.46,"t"],["“How do I get that time back?”",34.51,36.9,"t"],["It answers out loud.",37.35,39.15,"b"],["One click to the corner.",39.55,41.2,"b"],["Your optimal line, on track.",41.5,43.7,"b"],
["AI builds your next setup.",44.68,46.68,"b"],["Drive it.",49.03,50.38,"b"],["Then let the data judge.",50.68,52.38,"b"],["Repeat.",54.72,55.92,"b"],
["Every session, analysed.",56.25,58.05,"b"],["Lap after lap. Line by line.",58.25,60.32,"b"],
["Overlays for stream and screen.",68.92,70.94,"c"],
["All your racing in one place.",74.64,77.34,"b"],["Every track you drive.",77.69,79.44,"b"],["Know your pace.",81.24,82.6,"b"],["See yourself getting faster.",82.75,84.5,"b"],
["Know your driving.",84.84,87.59,"b"],["Every track.",87.9,90.55,"b"],["Every car.",90.94,92.74,"b"],["Every lap, in 3D.",94.84,98.84,"b"]].map(([text, a, b, place]) => [text, round(a * R), round(b * R), place]);
export const SHADES = [[3.06,8.67,"b"],[8.67,13.26,"b"],[20.40,27.54,"t"],[27.54,30.55,"b"],[33.66,37.1,"t"],[37.1,43.86,"b"],[44.58,46.78,"b"],[48.96,52.53,"b"],[54.57,56.1,"b"],[56.1,60.52,"b"],[68.34,71.04,"b"],[74.46,79.56,"b"],[81.09,87.72,"b"],[90.78,98.94,"b"]].map(([a, b, place]) => [round(a * R), round(b * R), place]);

export const VOICES = [["driver", 34.327], ["answer", 37.213], ["caution", 66.73]].map(([id, at]) => [id, at * R]);
export const VOCALS_OUT = [33.1 * R + 0.9, 43.86 * R - 0.9];
