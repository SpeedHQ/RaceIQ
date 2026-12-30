// The effects layer: markup, styles and timeline for everything listed in FX (cut.mjs).
import { FX, SHOTS, WIDGETS, shotEnd } from "./cut.mjs";

const shot = id => SHOTS.find(s => s[0] === id);
const span = (from, to) => `data-start="${from}" data-duration="${(to - from).toFixed(3)}"`;
// x in px, colour, length, delay, width
const STREAKS = [[210, "#22d3ee", 860, 0, 12], [392, "#f2f6f8", 520, 0.06, 5], [1130, "#f97316", 760, 0.03, 10], [1478, "#22d3ee", 980, 0.08, 7], [1716, "#3b82f6", 640, 0.01, 12]];

export const fxCss = `.lift{position:absolute;overflow:hidden;border-radius:14px;opacity:0;box-shadow:0 0 0 1.5px #22d3ee,0 24px 70px #000}.lift video{position:absolute;width:1920px;height:1080px;object-fit:cover}
.fxdim{position:absolute;inset:0;background:#050607;opacity:0}#fx{pointer-events:none;z-index:8}.streak{position:absolute;top:0;opacity:0;border-radius:4px}.bloom{position:absolute;inset:0;opacity:0;mix-blend-mode:screen}
#echo{position:absolute;inset:0;width:1920px;height:1080px;overflow:visible}#echo path{fill:none;stroke:#22d3ee;stroke-linecap:round;opacity:0}`;

export const liftHtml = id => FX.lifts.filter(l => l[0] === id).map(([, [x, y, w, h]]) => {
  const s = shot(id);
  return `<div id="D${id}" class="fxdim"></div><div id="F${id}" class="lift" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px"><video id="vf${id}" class="clip" src="assets/${id}.mp4" ${span(s[2], shotEnd(s))} data-track-index="60" muted playsinline style="left:${-x}px;top:${-y}px"></video></div>`;
}).join("");

export const fxHtml = `<div id="fx" class="layer" data-layout-allow-overflow>
${FX.streaks.map(id => STREAKS.map(([x, colour, length, , width], k) => `<div id="st${id}${k}" class="streak" style="left:${x}px;width:${width}px;height:${length}px;background:linear-gradient(${colour},transparent)"></div>`).join("")).join("\n")}
${FX.impacts.map(([id, x, y]) => `<div id="bl${id}" class="bloom" style="background:radial-gradient(circle at ${x}% ${y}%,rgba(34,211,238,.6),rgba(34,211,238,.14) 38%,transparent 68%)"></div>`).join("")}
${FX.echo ? `<svg id="echo" viewBox="0 0 1920 1080"><path/><path/><path/></svg>` : ""}</div>`;

export const fxTimeline = `{const FX=${JSON.stringify(FX)},CUT=${JSON.stringify(Object.fromEntries(SHOTS.map(s => [s[0], [s[2], shotEnd(s)]])))},STREAKS=${JSON.stringify(STREAKS)};
for(const [id,,at,hold,scale,[x,y]] of FX.lifts){const [a,end]=CUT[id],f="#F"+id,d="#D"+id,t=a+at;
tl.set(f,{opacity:1},t).fromTo(f,{x:0,y:0,scale:1},{x,y,scale,transformOrigin:"0% 50%",duration:.32,ease:"back.out(1.5)",immediateRender:false},t).fromTo(d,{opacity:0},{opacity:.72,duration:.2,ease:"power2.out",immediateRender:false},t);
if(t+hold<end)tl.to(f,{x:0,y:0,scale:1,duration:.22,ease:"power3.inOut"},t+hold).to(d,{opacity:0,duration:.22,ease:"power2.in"},t+hold).set(f,{opacity:0},t+hold+.22)}
for(const id of FX.streaks)STREAKS.forEach(([,,length,delay],k)=>{const q="#st"+id+k,t=CUT[id][0]+delay;tl.set(q,{opacity:1},t).fromTo(q,{y:1080},{y:-length,duration:.42,ease:"power2.inOut",immediateRender:false},t).set(q,{opacity:0},t+.42)});
for(const [id] of FX.impacts){const t=CUT[id][0];tl.fromTo("#L"+id,{scale:1.09},{scale:1,duration:.4,ease:"expo.out",immediateRender:false},t).fromTo("#bl"+id,{opacity:1},{opacity:0,duration:.6,ease:"power2.out",immediateRender:false},t)}
if(FX.widgets)for(const [n,t] of ${JSON.stringify(WIDGETS.map(w => [w[0], w[1]]))})tl.fromTo("#w"+n,{boxShadow:"0 0 0 3px rgba(34,211,238,1),0 0 60px rgba(34,211,238,.7)"},{boxShadow:"0 0 0 3px rgba(34,211,238,0),0 0 60px rgba(34,211,238,0)",duration:.55,ease:"power2.out",immediateRender:false},t);
if(FX.echo){const d="M"+SIGX.logoLine().map(q=>q[0].toFixed(1)+" "+q[1].toFixed(1)).join("L");document.querySelectorAll("#echo path").forEach((path,k)=>{path.setAttribute("d",d);const t=FX.echo+k*.12;
tl.fromTo(path,{opacity:.8-.2*k,scale:1,strokeWidth:9-2*k},{opacity:0,scale:1.5+.35*k,strokeWidth:1,svgOrigin:"960 346",duration:.9,ease:"power3.out",immediateRender:false},t)})}}
`;
