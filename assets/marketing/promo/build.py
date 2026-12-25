import re,subprocess as sp,os,json,sys,shutil
HERE=os.path.dirname(os.path.abspath(__file__)); OUT=os.path.abspath(os.path.join(HERE,"../../../tmp/promo"))
RL="rl" in sys.argv; R=.4807/.51 if RL else 1; P=OUT+"/redline" if RL else OUT; os.makedirs(P+"/assets",exist_ok=True); os.chdir(P); K=HERE+"/clips/"
shutil.copytree(HERE+"/static/fonts","assets/fonts",dirs_exist_ok=True); shutil.copyfile(HERE+"/static/gsap.min.js","assets/gsap.min.js"); shutil.copyfile(HERE+"/static/hyperframes.json","hyperframes.json")
END=round(107.52*R*30)/30
ff=lambda *a: sp.run(["ffmpeg","-v","error","-y",*a],check=True)
IO="power2.inOut"; UI=440
CUTS=[0,1.27,2.25,3.04,4.33,5.61] if RL else [0,1.21,2.06,3.41,4.44,5.65]; WIN=[0,.8,1.8,2.6,3.8,5.1]
CT=[20.40+c/R for c in CUTS]+[27.54]
# cq clips were filmed in real time against the song, so speed R cancels the /R below
CMP=[(f"c{k+1}",f"cq{k+1}",CT[k],CT[k+1],round(CUTS[k]-WIN[k],3),R,[(CT[k],.5,.56,1.12),(CT[k]+.25,.5,.56,1.0,"power3.out"),(CT[k+1],.5,.56,1.04,"sine.inOut")],0,540) for k in range(6)]
# id src t0 t1 ss speed cam[(t,cx,cy,s,ease)] fade-in anchor-y
S=[("h1","a1",0,1.02,0,1,[(0,.32,.47,2.7),(1.02,.31,.47,2.2)],0,540),
("h2","a2",1.02,2.04,0,1,[(1.02,.5,.42,1.7),(2.04,.5,.5,1.35)],0,540),
("h3","a3",2.04,3.06,0,1,[(2.04,.5,.5,1.15),(3.06,.52,.5,1.3)],0,540),
("r1","h7",3.06,5.61,.6,1,[(3.06,.5,.5,1.14),(5.61,.5,.5,1.0,"sine.inOut")],0,540),
("r2","s7",5.61,8.67,0,1,[(5.61,.5,.5,1.16),(8.67,.5,.5,1.02,"sine.inOut")],.6,540),
("sus","susE",8.67,11.22,.5,1,[(8.67,.5,.5,1.0),(11.22,.5,.5,1.02,"sine.inOut")],.2,540),
("data","dspinM",11.22,13.26,.7,1.1,[(11.22,.5,.5,1.0),(13.26,.5,.5,1.02,"sine.inOut")],0,540),
("h4","a4",13.26,14.28,0,1,[(13.26,.62,.58,1.3),(14.28,.64,.6,2.1,IO)],0,540),
*CMP,
("ins","ins97",27.54,33.66,.1,1,[(27.54,.5,.5,1.0),(28.0,.5,.5,1.0),(29.4,.66,.45,1.3,IO),(33.66,.66,.45,1.34)],.2,540),
("voice","voice96",33.66,41.31,0,1,[(33.66,.5,.5,1.0),(34.1,.5,.5,1.0),(35.0,.81,.8,2.0,IO),(37.0,.81,.78,2.1),(37.8,.81,.38,2.1,IO),(39.3,.81,.38,2.16),(40.2,.44,.47,1.18,IO),(41.31,.43,.47,1.24)],.2,540),
("e1","rc3",41.31,43.86,.1,1,[(41.31,.5,.5,1.0),(41.7,.5,.5,1.0),(42.7,.53,.36,1.35,IO),(43.86,.53,.36,1.37)],0,540),
("xa","apply1",43.86,48.96,.6,1.15,[(43.86,.5,.5,1.0),(44.12,.5,.5,1.0),(44.92,.86,.5,2.0,IO),(46.38,.86,.5,2.05),(46.88,.86,.72,2.05,IO),(47.28,.86,.72,2.05),(47.92,.35,.36,1.38,IO),(48.96,.35,.36,1.42)],.2,540),
("x1","y1",48.96,50.49,0,1,[(48.96,.5,.5,1.2),(50.49,.5,.5,1.05)],0,540),
("xb","apply2",50.49,52.53,0,1,[(50.49,.35,.4,1.36),(52.53,.35,.42,1.42)],.2,440),
("xc","apply2",52.53,54.57,3.0,1.2,[(52.53,.86,.55,1.8),(53.32,.86,.6,1.9),(54.57,.86,.62,2.05,"sine.inOut")],.2,540),
("x2","y2",54.57,56.1,0,1,[(54.57,.5,.5,1.25),(56.1,.5,.5,1.05)],0,540),
('deb', 'deb80', 56.1, 58.14, 0, 1, [(56.1, 0.35, 0.5, 1.3), (58.14, 0.42, 0.48, 1.2, 'sine.inOut')], 0.2, 540),
("ses","sess97",58.14,65.28,.4,1.3,[(58.14,.5,.5,1.12),(60.3,.5,.5,1.0,IO),(65.28,.52,.48,1.08,"sine.inOut")],.2,540),
("ovl","f1",68.34,74.46,0,1,[(68.34,.5,.5,1.15),(69.16,.5,.5,1.02,"power2.out"),(74.46,.5,.5,1.0,"sine.inOut")],0,540),
("home","home96",74.46,77.52,.1,1.3,[(74.46,.5,.5,1.0),(77.52,.5,.5,1.05,"sine.inOut")],.2,UI),
("tl","tlist96",77.52,79.56,.95,1,[(77.52,.5,.5,1.0),(78.34,.5,.5,1.0),(79.56,.55,.45,1.3,IO)],.2,UI),
("trk","track96",79.56,81.09,0,1,[(79.56,.5,.5,1.0),(81.09,.42,.5,1.15,"sine.inOut")],.2,UI),
("pace","pace96",81.09,84.66,.35,1.15,[(81.09,.5,.5,1.0),(81.9,.5,.5,1.0),(83.2,.39,.39,1.28,IO),(84.66,.39,.38,1.32)],.2,UI),
("d1","drv80",84.66,87.72,.1,1.5,[(84.66,.5,.5,1.0),(86.14,.5,.5,1.0),(87.72,.5,.55,1.2,"sine.inOut")],.2,UI),
("car","car96",90.78,92.82,.1,1,[(90.78,.5,.5,1.0),(92.82,.5,.5,1.12,"sine.inOut")],.2,UI),
("z3","z3",92.82,94.35,0,1,[(92.82,.5,.55,1.25),(94.35,.5,.55,1.05)],0,540),
("z1","z1",94.35,95.88,0,1,[(94.35,.5,.5,1.05),(95.88,.5,.5,1.25)],0,540),
("z2","z2",95.88,97.41,0,1,[(95.88,.5,.5,1.25),(97.41,.5,.5,1.05)],0,540),
("z4","y4",97.41,98.94,0,1,[(97.41,.5,.5,1.0),(98.94,.5,.5,1.25)],0,540),
("z5","w3",98.94,100.98,.12,1.1,[(98.94,.5,.5,1.0),(100.98,.5,.5,1.12,"sine.inOut")],0,540),
("z6","g4",100.98,102,0,.8,[(100.98,.5,.55,1.15),(102,.5,.6,2.6,"power2.in")],0,540)]
src3d={"h7","s7","rc3","w3","b1","c1","d1","e1","f1","g1","g2","g3","g4","k1","k2","k3","k4","k5","x1","x2","h6","s6","rl1","rl2","y1","y2","y4","y5","s4","z1","z2","z3","z4"}
o0=68.34*R
W=[("radar",.51,740,240,440),("brakepoints",1.02,40,40,500),("delta",1.53,680,40,560),("standings",2.04,40,258,460),("trackzoom",2.55,1540,40,340),("pitwindow",3.06,1560,404,320),("damage",3.57,1500,714,380),("tiregauges",4.08,40,711,460),("segments",4.59,720,742,480),("inputs",5.10,720,845,480)]
W=[(n,round(o0+d*R,3),x,y,w) for n,d,x,y,w in W]
WS={"pitwindow":(1680,1440),"segments":(2560,480),"damage":(1680,1440),"trackzoom":(1680,1680),"brakepoints":(2148,834),"tiregauges":(2100,1500),"timing":(2560,480),"delta":(2560,320),"standings":(1680,1120),"tires":(1680,1488),"radar":(1200,1200),"relative":(1680,544),"driving":(2560,800),"inputs":(2560,1040)}
S=[(z[0],z[1],round(z[2]*R,3),round(z[3]*R,3),z[4],z[5]/R,[(round(c[0]*R,3),*c[1:]) for c in z[6]],z[7],z[8]) for z in S]
only=[a for a in sys.argv[1:] if a not in("clips","rl")]; nxt={s[0]:(S[i+1] if i+1<len(S) else None) for i,s in enumerate(S)}
def ext(s): n=nxt[s[0]]; return round(s[3]+(n[7]+.07 if n and n[7] and abs(n[2]-s[3])<.01 else 0),3)
if "clips" in sys.argv:
    for s in S:
        i,src,a,b,ss,sp_=s[:6]
        if only and i not in only: continue
        big="scale=3200:-2" if src in("a1","a4","k1","k2","k3","k4") else "scale=2208:-2" if src in src3d or src in("a2","a3") else "scale=3200:1800"
        ff("-ss",str(ss),"-i",K+src+".mp4","-vf",f"setpts=(PTS-STARTPTS)/{sp_},fps=30,{big},setsar=1,tpad=stop_mode=clone:stop_duration=1.2","-t",f"{ext(s)-a+.1:.3f}","-c:v","libx264","-crf","16","-preset","medium","-g","15","-pix_fmt","yuv420p","-an",f"assets/{i}.mp4")
    if not only or "w" in only:
        for n,a,x,y,w in W: ff("-ss",f"{(a-o0)/R+.3:.3f}","-i",f"{K}ov80-{n}.mp4","-vf",f"setpts=(PTS-STARTPTS)*{R},fps=30,scale={w*2//2*2}:-2,setsar=1","-t",f"{74.46*R-a+.3:.3f}","-c:v","libx264","-crf","15","-g","15","-pix_fmt","yuv420p","-an",f"assets/w-{n}.mp4")
    keep={s[0]+".mp4" for s in S}|{f"w-{w[0]}.mp4" for w in W}
    for f in os.listdir("assets"):
        if f.endswith(".mp4") and f not in keep: os.remove("assets/"+f)
art=open(HERE+"/art/scenes.html").read(); sig=open(HERE+"/art/signals.html").read()
def parts(h): return h[h.index("<style>")+7:h.index("</style>")],re.findall(r'<section id="(art-\w+)"[^>]*>(.*?)</section>',h,re.S),re.findall(r"<script>(.*?)</script>",h,re.S)
c1,s1,j1=parts(art); c2,s2,j2=parts(sig)
c1="\n".join(l for l in c1.split("\n") if not re.search("#art-(ring|waves|end)",l))
acss=c1+"\n"+c2; asec=[x for x in s1 if x[0] in("art-flow","art-trend")]+s2
scr=[j1[0]+j1[1],"const SIGX=(()=>{"+j2[0]+"\nreturn{buildSig,buildEnd}})();"]
AT={"art-sig":(14.28,20.40,0,0),"art-flow":(65.28,68.34,.3,.3),"art-trend":(87.72,90.78,0,0),"art-end":(102,107.52,0,0)}
AT={k:(round(v[0]*R,3),round(v[1]*R,3) if k!="art-end" else END,*v[2:]) for k,v in AT.items()}
T=[("Drive.",.05,1.02,"mid"),("Decode.",1.02,2.04,"mid"),("Repeat.",2.04,3.06,"mid"),
("Your lap, rebuilt in 3D.",3.2,5.4,"b"),("Every bump. Every slide.",5.95,8.5,"b"),("Watch the suspension work.",8.8,11.05,"b"),("The numbers behind the slide.",11.35,13.1,"b"),
("Half a second lost. <em>See where.</em>",20.55,CT[3]-.05,"t"),("Same spot. Different speed.",CT[3]+.05,27.3,"t"),("Click it. See it happen.",27.8,30.3,"b"),
("Just ask.",33.76,34.46,"t"),("“How do I get that time back?”",34.51,36.9,"t"),("It answers out loud.",37.35,39.15,"b"),("One click to the corner.",39.55,41.2,"b"),("Your optimal line, on track.",41.5,43.7,"b"),
("AI builds your next setup.",44.68,46.68,"b"),("Drive it.",49.03,50.38,"b"),("Then let the data judge.",50.68,52.38,"b"),("Repeat.",54.72,55.92,"b"),
("Every session, analysed.",56.25,58.05,"b"),("Lap after lap. Line by line.",58.25,60.32,"b"),
("Overlays for stream and screen.",68.92,70.94,"c"),
("All your racing in one place.",74.64,77.34,"b"),("Every track you drive.",77.69,79.44,"b"),("Know your pace.",81.24,82.6,"b"),("See yourself getting faster.",82.75,84.5,"b"),
("Know your driving.",84.84,87.59,"b"),("Every track.",87.9,90.55,"b"),("Every car.",90.94,92.74,"b"),("Every lap, in 3D.",94.84,98.84,"b")]
T=[(h,round(x*R,3),round(y*R,3),c) for h,x,y,c in T]
SH=[(3.06,8.67,"b"),(8.67,13.26,"b"),(20.40,27.54,"t"),(27.54,30.55,"b"),(33.66,37.1,"t"),(37.1,43.86,"b"),(44.58,46.78,"b"),(48.96,52.53,"b"),(54.57,56.1,"b"),(56.1,60.52,"b"),(68.34,71.04,"b"),(74.46,79.56,"b"),(81.09,87.72,"b"),(90.78,98.94,"b")]
SH=[(round(x*R,3),round(y*R,3),c) for x,y,c in SH]
def dur(a,b): return f'data-start="{round(a,3)}" data-duration="{round(b-a,3)}"'
vid="\n".join(f'<div id="L{s[0]}" class="layer"><div id="C{s[0]}" class="cam"><video id="v{s[0]}" class="clip" src="assets/{s[0]}.mp4" {dur(s[2],ext(s))} data-track-index="{k%2}" muted playsinline></video>'+("".join(f'<div id="w{n}" class="wid" style="left:{x}px;top:{y}px;width:{w}px;height:{round(w*WS[n][1]/WS[n][0])}px"><div class="{"see" if n=="radar" else "full"}"><video id="vw{n}" class="clip" src="assets/w-{n}.mp4" {dur(aa,ext(s))} data-track-index="{10+j}" muted playsinline></video></div></div>' for j,(n,aa,x,y,w) in enumerate(W)) if s[0]=="ovl" else "")+'</div></div>' for k,s in enumerate(S))
arts="\n".join(f'<div id="A{i}" class="clip layer artwrap" {dur(AT[i][0],AT[i][1]+AT[i][3])} data-track-index="{40+k%2}"><section id="{i}">{x}</section></div>' for k,(i,x) in enumerate(asec))
txt="\n".join(f'<div id="t{k}" class="clip txt {c}" {dur(a,b)} data-track-index="{30+k%2}"><div id="ti{k}" class="ti">{h}</div></div>' for k,(h,a,b,c) in enumerate(T))
shd="\n".join(f'<div id="sh{k}" class="clip shade {"top" if c=="t" else ""}" {dur(a,b)} data-track-index="{20+k%2}"></div>' for k,(a,b,c) in enumerate(SH))
css=acss+'''
#root{position:relative;width:1920px;height:1080px;overflow:hidden;background:#050607;color:#f2f6f8;font-family:"Geist",sans-serif}
.layer{position:absolute;inset:0;overflow:hidden}.cam{position:absolute;left:0;top:0;width:1920px;height:1080px;transform-origin:0 0}.cam>video{position:absolute;left:0;top:0;width:1920px;height:1080px;object-fit:cover}
.wid{position:absolute;overflow:hidden;border-radius:6px;opacity:0}#wradar{border-radius:50%;box-shadow:0 0 0 2px #273139}.see{height:100%;opacity:.68;filter:brightness(1.4)}.wid:not(#wradar){box-shadow:0 0 0 1px #273139}.full{height:100%}.wid video{width:100%;height:100%;display:block}
.artwrap{background:#050607;z-index:2}.shade{position:absolute;inset:0;z-index:5;background:linear-gradient(to top,rgba(5,6,7,.94) 6%,rgba(5,6,7,.75) 20%,rgba(5,6,7,0) 42%)}.shade.top{background:linear-gradient(to bottom,rgba(5,6,7,.95) 8%,rgba(5,6,7,.8) 22%,rgba(5,6,7,0) 44%)}
.txt{position:absolute;z-index:12;left:96px;right:96px;overflow:hidden;padding:0 0 18px;font-weight:800;font-size:104px;line-height:1.05;letter-spacing:-5px;white-space:nowrap}.txt.b,.txt.c{bottom:62px}.txt.t{top:70px}.txt.mid{bottom:70px;font-size:190px;letter-spacing:-9px}.txt em{font-style:normal;color:#22d3ee}

'''
js='''
window.__timelines=window.__timelines||{};
const tl=gsap.timeline({paused:true});
const S=%s, T=%s, W=%s, A=%s, SH=%s;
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
T.forEach(([a,b],k)=>{const q="#ti"+k,f=b-a<1.1;tl.fromTo(q,{yPercent:110},{yPercent:0,duration:f?.25:.45,ease:"power3.out"},a);if(!f)tl.to(q,{yPercent:-115,duration:.3,ease:"power2.in"},b-.3);});
SH.forEach(([a,b],k)=>{tl.fromTo("#sh"+k,{opacity:0},{opacity:1,duration:.3,ease:"none"},a).to("#sh"+k,{opacity:0,duration:.3,ease:"none"},b-.3);});
for(const [n,a] of W)tl.fromTo("#w"+n,{opacity:0,scale:1.08},{opacity:1,scale:1,duration:.3,ease:"power2.out"},a);
for(const [id,a,b,i,o] of A){if(i)tl.fromTo("#A"+id,{opacity:0},{opacity:1,duration:i,ease:"sine.inOut"},a);if(o)tl.to("#A"+id,{opacity:0,duration:o,ease:"sine.inOut"},b);}
const TS=%s;for(const [f,t] of [[SIGX.buildSig,14.28],[buildFlow,65.28],[buildTrend,87.72],[SIGX.buildEnd,102]]){const q=gsap.timeline();f(q,0);q.timeScale(1/TS);tl.add(q,t*TS)}
tl.set({}, {}, %s);
window.__timelines["raceiq-promo"]=tl;
'''%(json.dumps([[s[0],s[2],s[6],s[7],s[8],ext(s)] for s in S]),json.dumps([[t[1],t[2]] for t in T]),json.dumps([[w[0],w[1]] for w in W]),json.dumps([[k,*v] for k,v in AT.items()]),json.dumps([[s[0],s[1]] for s in SH]),R,END)
html=f'''<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=1920, height=1080"><title>RaceIQ promo</title>
<script src="assets/gsap.min.js"></script>
<style>{css}</style></head><body>
<div id="root" data-composition-id="raceiq-promo" data-start="0" data-duration="{END}" data-width="1920" data-height="1080" data-fps="30">
<div id="footage" class="layer" data-layout-allow-overflow>
{vid}
</div>
{arts}
{shd}
{txt}
<audio id="mix" src="assets/mix.mp3" data-start="0" data-duration="{END}" data-track-index="50" data-volume="1"></audio>
</div>
<script>{scr[0]}</script>
<script>{scr[1]}</script>
<script>{js}</script></body></html>'''
open("index.html","w").write(html); print("ok",len(html))
