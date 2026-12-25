import { resolve } from "node:path";

export const redline = process.argv.includes("rl");
export const HERE = import.meta.dirname;
export const OUT = resolve(HERE, "../../../tmp/promo");
export const PROJECT = redline ? `${OUT}/redline` : OUT;

export const round = (x, digits = 3) => Number(x.toFixed(digits));
// Times are written for "Heart on Red"; Redline's faster beat shrinks them all by this ratio.
export const R = redline ? 0.4807 / 0.51 : 1;
export const END = Math.round(84.66 * R * 30) / 30;

// id, clip, start, end, skip into clip, speed, camera [time, x, y, scale, ease], fade-in, anchor y
const shots = [
["dv","dive",4.08,6.63,0.1,1,[[4.08,0.5,0.5,1.0],[6.63,0.5,0.5,1.0]],0,540],
["k1","fr1",6.63,7.14,0.1,1,[[6.63,0.5,0.5,1.0],[7.14,0.5,0.5,1.0]],0,540],
["k2","fr2",7.14,7.65,0.1,1,[[7.14,0.5,0.5,1.0],[7.65,0.5,0.5,1.0]],0,540],
["k3","fr3",7.65,8.16,0.12,1,[[7.65,0.5,0.5,1.0],[8.16,0.5,0.5,1.0]],0,540],
["k4","fr4",8.16,8.67,0.1,1,[[8.16,0.5,0.5,1.0],[8.67,0.5,0.5,1.0]],0,540],
["sus","susE",8.67,10.2,0.9,1,[[8.67,0.5,0.5,1.0],[10.2,0.5,0.5,1.0]],0,540],
["spn","sp",10.2,11.73,0.2,1,[[10.2,0.5,0.5,1.0],[11.73,0.5,0.5,1.0]],0,540],
["data","dspinM",11.73,13.26,1.3,1.1,[[11.73,0.5,0.5,1.0],[13.26,0.5,0.5,1.0]],0,540],
["frz","fz",16.32,19.38,0.2,1,[[16.32,0.5,0.5,1.0],[19.38,0.5,0.5,1.0]],0,540],
["ins","ins97",19.38,23.46,0.1,1.5,[[19.38,0.5,0.5,1.0],[19.7,0.5,0.5,1.0],[20.6,0.66,0.45,1.3,"power2.inOut"],[23.46,0.66,0.45,1.34]],0,540],
["c1","ca",23.46,24.99,0.1,1,[[23.46,0.5,0.5,1.0],[24.99,0.5,0.5,1.0]],0,540],
["c2","cb",24.99,26.52,0.1,1,[[24.99,0.5,0.5,1.0],[26.52,0.5,0.5,1.0]],0,540],
["c3","cc",26.52,28.05,0.4,1,[[26.52,0.5,0.5,1.0],[28.05,0.5,0.5,1.0]],0,540],
["gp","gap",28.05,30.6,0.1333,1,[[28.05,0.5,0.5,1.0],[30.6,0.5,0.5,1.0]],0,540],
["voice","voice96",30.6,38.25,0,1,[[30.6,0.5,0.5,1.0],[31.04,0.5,0.5,1.0],[31.94,0.81,0.8,2.0,"power2.inOut"],[33.94,0.81,0.78,2.1],[34.74,0.81,0.38,2.1,"power2.inOut"],[36.24,0.81,0.38,2.16],[37.14,0.44,0.47,1.18,"power2.inOut"],[38.25,0.43,0.47,1.24]],0,540],
["e1","rc3",38.25,40.29,0.1,1.2,[[38.25,0.5,0.5,1.0],[38.5,0.5,0.5,1.0],[39.3,0.53,0.36,1.35,"power2.inOut"],[40.29,0.53,0.36,1.37]],0,540],
["xa","apply1",40.29,43.86,0.6,1.62,[[40.29,0.5,0.5,1.0],[40.47,0.5,0.5,1.0],[41.03,0.86,0.5,2.0,"power2.inOut"],[42.06,0.86,0.5,2.05],[42.41,0.86,0.72,2.05,"power2.inOut"],[42.69,0.86,0.72,2.05],[43.14,0.35,0.36,1.38,"power2.inOut"],[43.86,0.35,0.36,1.42]],0,540],
["pay","po",46.92,48.96,0.1,1,[[46.92,0.5,0.5,1.0],[48.96,0.5,0.5,1.0]],0,540],
["xb","apply2",48.96,51,0.3,1.7,[[48.96,0.35,0.4,1.36],[49.88,0.35,0.41,1.39],[50.38,0.86,0.36,2.0,"power2.inOut"],[51,0.86,0.37,2.04]],0,440],
["ovl","rl",57.12,64.26,0,1,[[57.12,0.5,0.5,1.0],[64.26,0.5,0.5,1.0]],0,540],
["ses","sess97",64.26,66.81,3.6,1.7,[[64.26,0.5,0.5,1.0],[66.81,0.54,0.46,1.18,"sine.inOut"]],0,540],
["home","home96",66.81,67.83,0.5,1.8,[[66.81,0.5,0.5,1.0],[67.83,0.54,0.46,1.1,"sine.inOut"]],0.12,440],
["tl","tlist96",67.83,68.6,1.1,1.2,[[67.83,0.5,0.5,1.0],[68.6,0.54,0.46,1.12,"sine.inOut"]],0.12,440],
["trk","track96",68.6,69.36,0.3,1.2,[[68.6,0.5,0.5,1.0],[69.36,0.46,0.48,1.12,"sine.inOut"]],0.12,440],
["pace","pace96",69.36,71.4,0.5,1.7,[[69.36,0.5,0.5,1.0],[69.7,0.5,0.5,1.0],[70.5,0.39,0.39,1.28,"power2.inOut"],[71.4,0.39,0.38,1.32]],0.12,440],
["d1","drv80",71.4,72.42,0.2,1.5,[[71.4,0.5,0.5,1.0],[72.42,0.5,0.48,1.12,"sine.inOut"]],0.12,440],
["car","car96",73.95,74.97,0.5,1.4,[[73.95,0.5,0.5,1.0],[74.97,0.42,0.48,1.14,"sine.inOut"]],0,440],
["z1","fk",74.97,75.99,0.1,1,[[74.97,0.5,0.5,1.0],[75.99,0.5,0.5,1.0]],0,540],
["z2","ft",75.99,77.01,0.1,1,[[75.99,0.5,0.5,1.0],[77.01,0.5,0.5,1.0]],0,540],
["z4","fh",77.01,79.56,0.23,1,[[77.01,0.5,0.5,1.0],[79.56,0.5,0.5,1.0]],0,540]];
export const SHOTS = shots.map(([id, clip, a, b, skip, speed, cam, fade, anchor]) => [id, clip, round(a * R), round(b * R), skip, speed / R, cam.map(([t, ...c]) => [round(t * R), ...c]), fade, anchor]);
export const shotEnd = shot => {
  const next = SHOTS[SHOTS.indexOf(shot) + 1];
  return round(shot[3] + (next?.[7] && Math.abs(next[2] - shot[3]) < 0.01 ? next[7] + 0.07 : 0));
};

export const OVERLAYS_AT = 57.12 * R, OVERLAYS_END = 64.26 * R;
// id, seconds after OVERLAYS_AT, x, y, width
const widgets = [["radar",.51,740,240,440],["brakepoints",1.02,40,40,500],["delta",1.53,680,40,560],["standings",2.04,40,258,460],["trackzoom",2.55,1540,40,340],["pitwindow",3.06,1560,404,320],["damage",3.57,1500,714,380],["tiregauges",4.08,40,711,460],["segments",4.59,720,128,480],["inputs",5.10,720,845,480]];
export const WIDGETS = widgets.map(([id, delay, x, y, w]) => [id, round(OVERLAYS_AT + delay * R), x, y, w]);
export const WIDGET_SIZE = {"pitwindow":[1680,1440],"segments":[2560,480],"damage":[1680,1440],"trackzoom":[1680,1680],"brakepoints":[2148,834],"tiregauges":[2100,1500],"timing":[2560,480],"delta":[2560,320],"standings":[1680,1120],"tires":[1680,1488],"radar":[1200,1200],"relative":[1680,544],"driving":[2560,800],"inputs":[2560,1040]};

// section id, start, end, fade-in, fade-out
export const ART = [
  ["art-open", 0, 4.08, 0, 0], ["art-sig", 13.26, 16.32, 0, 0], ["art-gap", 28.05, 30.6, 0, 0], ["art-change", 43.86, 46.92, 0, 0],
  ["art-wing", 51, 52.53, 0, 0], ["art-loop", 52.53, 54.06, 0.15, 0.2], ["art-flow", 54.06, 57.12, 0.2, 0], ["art-trend", 72.42, 73.95, 0, 0], ["art-end", 79.56, 84.66, 0, 0],
].map(([id, a, b, fadeIn, fadeOut]) => [id, round(a * R), id === "art-end" ? END : round(b * R), fadeIn, fadeOut]);
// How much faster than drawn an illustration plays.
export const ART_PACE = { "art-sig": 1.5, "art-loop": 4 / 3, "art-trend": 2 };
export const CAPTIONS = [
  ["Your lap, reconstructed.", 4.2, 6.55, "b"], ["Exactly how it was.", 6.7, 8.6, "b"], ["Watch the suspension work.", 8.75, 10.12, "b"], ["The numbers behind the slide.", 11.8, 13.2, "b"],
  ["You lost <em>0.4s</em> here.", 16.9, 19.2, "b"], ["See the mistake.", 19.5, 21.9, "b"], ["One corner. <em>Two laps.</em>", 23.54, 26.44, "t"], ["Same spot. Different speed.", 26.58, 27.95, "t"],
  ["0.4 seconds. <em>17 metres.</em>", 28.15, 30.5, "b"],
  ["Ask how to fix it.", 30.7, 31.4, "t"], ["“How do I get that time back?”", 31.45, 33.84, "t"], ["It answers out loud.", 34.29, 36.09, "b"], ["One click to the corner.", 36.49, 38.14, "b"], ["Your optimal line, on track.", 38.35, 40.2, "b"],
  ["Change one thing.", 40.9, 42.5, "b"], ["One change. <em>More front grip.</em>", 44.0, 46.8, "b"], ["Drive it.", 47.0, 48.86, "b"], ["Did it work? <em>Ask the data.</em>", 49.03, 50.93, "b"], ["Next change. <em>Less drag.</em>", 51.06, 52.47, "b"], ["Repeat. <em>Get faster.</em>", 52.6, 53.95, "b"],
  ["Now go race.", 57.5, 59.8, "c"], ["Every session, analysed.", 64.36, 66.72, "b"], ["All your racing in one place.", 66.87, 67.8, "b"], ["Every track you drive.", 67.89, 69.32, "b"], ["See yourself getting faster.", 69.44, 71.34, "b"], ["Know your driving.", 71.46, 72.4, "b"],
  ["Every track.", 72.48, 73.92, "b"], ["Every car.", 74.0, 74.94, "b"], ["Every lap, in 3D.", 75.05, 78.0, "b"],
].map(([text, a, b, place]) => [text, round(a * R), round(b * R), place]);
export const SHADES = [
  [4.08, 13.26, "b"], [16.7, 22.0, "b"], [23.46, 28.05, "t"], [30.6, 34.04, "t"], [34.04, 40.29, "b"], [40.8, 42.6, "b"], [46.92, 51, "b"],
  [57.12, 60, "b"], [64.26, 72.42, "b"], [73.95, 78.1, "b"],
].map(([a, b, place]) => [round(a * R), round(b * R), place]);

export const VOICES = [["driver", 31.267], ["answer", 34.153], ["caution", 55.51]].map(([id, at]) => [id, at * R]);
export const VOCALS_OUT = [30.04 * R + 0.9, 40.8 * R - 0.9];
