import { fxCss, fxHtml, fxTimeline, liftHtml } from "./fx.mjs";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { NEUTRAL_GREYS, ART, ART_PACE, CAPTIONS, END, HERE, JOINS, LAPS, OVERLAYS_AT, OVERLAYS_END, PROJECT, R, REAL_TIME, SHADES, SHOTS, SPLIT, WIDGETS, WIDGET_SIZE, round, shotEnd } from "./cut.mjs";
import { field } from "./record/circuits.mjs";

mkdirSync(`${PROJECT}/assets`, { recursive: true });
process.chdir(PROJECT);
cpSync(`${HERE}/static/fonts`, "assets/fonts", { recursive: true });
cpSync(`${HERE}/static/gsap.min.js`, "assets/gsap.min.js");
cpSync(`${HERE}/static/hyperframes.json`, "hyperframes.json");

const args = process.argv.slice(2), only = args.filter(a => a !== "clips" && a !== "rl");
const encode = (skip, clip, filter, seconds, crf, preset, out) => {
  const { status, error } = spawnSync("ffmpeg", ["-v", "error", "-y", "-ss", String(skip), "-i", `${HERE}/clips/${clip}.mp4`, "-vf", `${filter},${NEUTRAL_GREYS}`, "-t", seconds.toFixed(3), "-c:v", "libx264", "-crf", String(crf), "-preset", preset, "-g", "15", "-pix_fmt", "yuv420p", "-an", `assets/${out}.mp4`], { stdio: "inherit" });
  if (error) throw error;
  if (status !== 0) throw new Error(`ffmpeg failed on ${clip}`);
};

if (args.includes("clips")) {
  const scenes3d = new Set(["dive", "fr1", "fr2", "fr3", "fr4", "sp", "fz", "po", "rl", "ca", "cb", "cc", "gap", "fk", "ft", "fh", "fhl", "fhp", "any31"]);
  // Bright lines and tires bleed a little light into the dark around them.
  const lit = "scale=2560:1440,eq=contrast=1.1:gamma=1.22,format=gbrp,split[base][light];[light]scale=640:360,curves=all='0/0 0.5/0 1/1',gblur=sigma=9,scale=2560:1440,format=gbrp[glow];[base][glow]blend=all_mode=screen:all_opacity=0.6,vignette=PI/9";
  for (const shot of SHOTS) {
    const [id, clip, a, , skip, speed] = shot;
    if (only.length && !only.includes(id)) continue;
    const scale = clip === "po" ? lit.replace("gamma=1.22", "brightness=0.03:gamma=1.6") : scenes3d.has(clip) ? lit : "scale=3200:1800";
    encode(skip, clip, `setpts=(PTS-STARTPTS)/${speed},fps=30,${scale},setsar=1,tpad=stop_mode=clone:stop_duration=1.2`, shotEnd(shot) - a + 0.1, 16, "medium", id);
  }
  if (!only.length || only.includes("w")) {
    for (const [id, a, , , w] of WIDGETS) encode((a - OVERLAYS_AT + 0.3).toFixed(3), `ov80-${id}`, `setpts=PTS-STARTPTS,fps=30,scale=${w * 2}:-2,setsar=1,tpad=stop_mode=clone:stop_duration=0.7`, OVERLAYS_END - a + 0.9, 15, "medium", `w-${id}`);
  }
  const keep = new Set([...SHOTS.map(s => `${s[0]}.mp4`), ...WIDGETS.map(w => `w-${w[0]}.mp4`)]);
  for (const f of readdirSync("assets")) if (f.endsWith(".mp4") && !keep.has(f)) rmSync(`assets/${f}`);
}

const parts = file => {
  const html = readFileSync(`${HERE}/art/${file}.html`, "utf8");
  return {
    css: html.slice(html.indexOf("<style>") + 7, html.indexOf("</style>")),
    sections: [...html.matchAll(/<section id="(art-\w+)"[^>]*>(.*?)<\/section>/gs)].map(m => [m[1], m[2]]),
    scripts: [...html.matchAll(/<script>(.*?)<\/script>/gs)].map(m => m[1]),
  };
};
const scenes = parts("scenes"), signals = parts("signals");
const artCss = `${scenes.css.split("\n").filter(l => !/#art-(ring|waves|end)/.test(l)).join("\n")}\n${signals.css}`;
const artSections = [...scenes.sections.filter(([id]) => ART.some(a => a[0] === id && id !== "art-end")), ...signals.sections.filter(([id]) => ART.some(a => a[0] === id))];

const span = (a, b) => `data-start="${round(a)}" data-duration="${round(b - a)}"`;
const widgetHtml = end => WIDGETS.map(([id, a, x, y, w], j) => `<div id="w${id}" class="wid" style="left:${x}px;top:${y}px;width:${w}px;height:${Math.round(w * WIDGET_SIZE[id][1] / WIDGET_SIZE[id][0])}px"><div class="${id === "radar" ? "see" : "full"}"><video id="vw${id}" class="clip" src="assets/w-${id}.mp4" ${span(a, end)} data-track-index="${10 + j}" muted playsinline></video></div></div>`).join("");
const footage = SHOTS.map((s, k) => `<div id="L${s[0]}" class="layer"><div id="C${s[0]}" class="cam"><video id="v${s[0]}" class="clip" src="assets/${s[0]}.mp4" ${span(s[2], shotEnd(s))} data-track-index="${s[0] === SPLIT.panel ? 5 : k % 2}" muted playsinline></video>${liftHtml(s[0])}${s[0] === "ovl" ? widgetHtml(OVERLAYS_END + JOINS.home.time) : ""}</div></div>`).join("\n");
const art = artSections.map(([id, body], k) => {
  const [, a, b, , fadeOut] = ART.find(x => x[0] === id);
  return `<div id="A${id}" class="clip layer artwrap" ${span(a, b + fadeOut)} data-track-index="${40 + k % 2}"><section id="${id}">${body}</section></div>`;
}).join("\n");
const laps = `<div id="Aart-laps" class="clip layer artwrap" ${span(LAPS.from, LAPS.end)} data-track-index="42"><section id="art-laps" style="background:none"><canvas width="1920" height="1080"></canvas></section></div>`;
const captions = CAPTIONS.map(([text, a, b, place], k) => `<div id="t${k}" class="clip txt ${place}" ${span(a, b)} data-track-index="${30 + k % 2}"><div id="ti${k}" class="ti">${text}</div></div>`).join("\n");
const shades = SHADES.map(([a, b, place], k) => `<div id="sh${k}" class="clip shade ${place === "t" ? "top" : ""}" ${span(a, b)} data-track-index="${20 + k % 2}"></div>`).join("\n");

const css = `${artCss}
${fxCss}
#root{position:relative;width:1920px;height:1080px;overflow:hidden;background:#050607;color:#f2f6f8;font-family:"Geist",sans-serif}
.layer{position:absolute;inset:0;overflow:hidden}.cam{position:absolute;left:0;top:0;width:1920px;height:1080px;transform-origin:0 0}.cam>video{position:absolute;left:0;top:0;width:1920px;height:1080px;object-fit:cover}
#L${SPLIT.panel}{z-index:6;background:#050607;box-shadow:-2px 0 0 #273139}
.edge{position:absolute;visibility:hidden;box-sizing:border-box}.edge.grow{border:3px solid #22d3ee}.edge.sweep{background:#22d3ee;box-shadow:0 0 24px #22d3ee}.wid{position:absolute;overflow:hidden;border-radius:6px;opacity:0}#wradar{border-radius:50%;box-shadow:0 0 0 2px #273139}.see{height:100%;opacity:.68;filter:brightness(1.4)}.wid:not(#wradar){box-shadow:0 0 0 1px #273139}.full{height:100%}.wid video{width:100%;height:100%;display:block}
.artwrap{background:#050607;z-index:2}#Aart-gap,#Aart-ask,#Aart-change,#Aart-wing,#Aart-flow{background:none}#Aart-laps{background:none;z-index:3}.shade{position:absolute;inset:0;z-index:5;background:linear-gradient(to top,rgba(5,6,7,.8) 4%,rgba(5,6,7,.45) 20%,rgba(5,6,7,0) 42%)}.shade.top{background:linear-gradient(to bottom,rgba(5,6,7,.95) 8%,rgba(5,6,7,.8) 22%,rgba(5,6,7,0) 44%)}
.txt{position:absolute;z-index:12;left:96px;right:96px;overflow:hidden;padding:0 0 18px;font-weight:800;font-size:104px;line-height:1.05;letter-spacing:-5px;white-space:nowrap}.txt.b,.txt.c{bottom:62px}.txt.t{top:70px}.txt.mid{bottom:70px;font-size:190px;letter-spacing:-9px}.txt em{font-style:normal;color:#22d3ee}.txt em.go{color:#34d399}.txt em.stop{color:#f87171}

`;
const timeline = `
window.__timelines=window.__timelines||{};
const tl=gsap.timeline({paused:true});
const S=${JSON.stringify(SHOTS.map(s => [s[0], s[2], s[6], s[7], s[8], shotEnd(s)]))}, T=${JSON.stringify(CAPTIONS.map((c, k) => [c[1], c[2], c[0].includes("<em>") ? "answer" : k % 2 ? "rise" : "wipe"]))}, W=${JSON.stringify(WIDGETS.map(w => [w[0], w[1]]))}, A=${JSON.stringify(ART)}, SH=${JSON.stringify(SHADES.map(s => [s[0], s[1]]))};
const tr=(x,y,s,ay)=>({x:Math.min(0,Math.max(1920-1920*s,960-x*1920*s)),y:Math.min(0,Math.max(1080-1080*s,ay-y*1080*s)),scale:s});
for(const [id,a,cam,f,ay,end] of S){
  const c="#C"+id,l="#L"+id;
  tl.set(l,{autoAlpha:f?0:1},f?0:a);
  if(!f&&a)tl.set(l,{autoAlpha:0},0);
  tl.set(c,tr(cam[0][1],cam[0][2],cam[0][3],ay),a);
  for(let k=1;k<cam.length;k++)tl.to(c,{...tr(cam[k][1],cam[k][2],cam[k][3],ay),duration:cam[k][0]-cam[k-1][0],ease:cam[k][4]||"none"},cam[k-1][0]);
  if(f)tl.fromTo(l,{autoAlpha:0},{autoAlpha:1,duration:f,ease:"sine.inOut",immediateRender:false},a);
  tl.set(l,{autoAlpha:0},end);
}
{const P=${JSON.stringify(SPLIT)},car="#C"+P.car,box="#L"+P.panel,page="#C"+P.panel,at=([w,row])=>{const s=w/P.width;return{x:-P.left*s,y:-row*s,scale:s}},[a,b]=P.slide,[c,d]=P.grow,grow={duration:d-c,ease:"power3.inOut"};
tl.set(box,{x:1920},0).set(page,at(P.from),${SHOTS.find(s => s[0] === SPLIT.panel)[2]});
tl.to(box,{x:1920-P.from[0],duration:b-a,ease:"power3.inOut"},a).to(car,{x:-P.from[0]/2,duration:b-a,ease:"power3.inOut"},a);
tl.to(box,{x:1920-P.to[0],...grow},c).to(car,{x:-P.to[0]/2,...grow},c).to(page,{...at(P.to),...grow},c);}
// Titles land and then hold still. Two-part titles land the second half a beat later; the rest rise or are uncovered from the left.
T.forEach(([a,b,how],k)=>{const q="#ti"+k,f=b-a<1.1,hidden="inset(-20% 100% -30% 0%)",shown="inset(-20% -5% -30% 0%)";
if(how==="wipe")tl.fromTo(q,{clipPath:hidden},{clipPath:shown,duration:.5,ease:"power3.out"},a);else tl.fromTo(q,{yPercent:110},{yPercent:0,duration:f?.25:.45,ease:"power3.out"},a);
if(how==="answer")tl.fromTo(q+" em",{clipPath:hidden},{clipPath:shown,duration:.45,ease:"power3.out"},a+${round(0.51 * R)});
if(!f)tl.to(q,{yPercent:-115,duration:.3,ease:"power2.in"},b-.3);});
SH.forEach(([a,b],k)=>{tl.fromTo("#sh"+k,{opacity:0},{opacity:1,duration:.3,ease:"none"},a).to("#sh"+k,{opacity:0,duration:.3,ease:"none"},b-.3);});
for(const [n,a] of W){tl.fromTo("#w"+n,{opacity:0,scale:1.08},{opacity:1,scale:1,duration:.3,ease:"power2.out"},a);}
for(const [id,a,b,i,o] of A){if(i)tl.fromTo("#A"+id,{opacity:0},{opacity:1,duration:i,ease:"sine.inOut"},a);if(o)tl.to("#A"+id,{opacity:0,duration:o,ease:"sine.inOut"},b);}
const J=${JSON.stringify(JOINS)};S.forEach(([id,a],k)=>{const j=J[id];if(!j)return;const l="#L"+id,e="#E"+id,was="#L"+S[k-1][0],o={duration:j.time,ease:"power3.inOut"};
if(j.kind==="push"){tl.fromTo(l,{x:1920*j.x,y:1080*j.y},{x:0,y:0,...o,immediateRender:false},a).to(was,{x:-1920*j.x,y:-1080*j.y,...o},a);return}
tl.set(e,{autoAlpha:1},a);
if(j.kind==="sweep"){tl.fromTo(l,{clipPath:"inset(0px 1920px 0px 0px)"},{clipPath:"inset(0px 0px 0px 0px)",...o,immediateRender:false},a).fromTo(e,{left:-4,top:0,width:4,height:1080},{left:1920,...o,immediateRender:false},a)}
else{const [x,y,w,h]=j.from;tl.fromTo(l,{clipPath:"inset("+y+"px "+(1920-x-w)+"px "+(1080-y-h)+"px "+x+"px round 12px)"},{clipPath:"inset(0px 0px 0px 0px round 0px)",...o,immediateRender:false},a).fromTo(e,{left:x,top:y,width:w,height:h,borderRadius:12},{left:0,top:0,width:1920,height:1080,borderRadius:0,...o,immediateRender:false},a)}
tl.set(e,{autoAlpha:0},a+j.time)});
const TS=${R},PACE=${JSON.stringify(ART_PACE)},REAL=${JSON.stringify(REAL_TIME)};for(const [f,t] of [[buildOpen,"art-open"],[SIGX.buildSig,"art-sig"],[buildGap,"art-gap"],[buildAsk,"art-ask"],[buildChange,"art-change"],[buildWing,"art-wing"],[buildLoop,"art-loop"],[buildFlow,"art-flow"],[buildTrend,"art-trend"],[SIGX.buildEnd,"art-end"]]){if(!A.some(a=>a[0]===t))continue;const q=gsap.timeline();f(q,0);q.timeScale((PACE[t]||1)/(REAL.includes(t)?1:TS));tl.add(q,A.find(a=>a[0]===t)[1])}
buildLaps(tl,{...${JSON.stringify(LAPS)},field:LAPS_FIELD,line:SIGX.logoLine()});
${fxTimeline}tl.set({}, {}, ${END});
window.__timelines["raceiq-promo"]=tl;
`;
writeFileSync("index.html", `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"><title>RaceIQ promo</title>
<script src="assets/gsap.min.js"></script>
<style>${css}</style></head><body>
<div id="root" data-composition-id="raceiq-promo" data-start="0" data-duration="${END}" data-width="1920" data-height="1080" data-fps="30">
<div id="footage" class="layer" data-layout-allow-overflow>
${footage}
${Object.entries(JOINS).filter(([, j]) => j.kind !== "push").map(([id, j]) => `<div id="E${id}" class="edge ${j.kind}"></div>`).join("")}
</div>
${art}
${laps}
${fxHtml}
${shades}
${captions}
<audio id="mix" src="assets/mix.mp3" data-start="0" data-duration="${END}" data-track-index="50" data-volume="1"></audio>
</div>
<script>const GAP_DATA=${readFileSync(`${HERE}/clips/gap.json`, "utf8")};${scenes.scripts[0]}${scenes.scripts[1]}</script>
<script>const SIGX=(()=>{${signals.scripts[0]}
return{buildSig,buildEnd,logoLine}})();const LAPS_FIELD=${JSON.stringify(field(LAPS.take))};${readFileSync(`${HERE}/art/laps.js`, "utf8")}</script>
<script>${timeline}</script></body></html>`);
console.log(`built ${PROJECT}`);
