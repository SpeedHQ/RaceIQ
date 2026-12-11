import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
const browser = await chromium.launch({ channel:'chrome', args:['--enable-unsafe-swiftshader'] });
try {
 const p = await browser.newPage({viewport:{width:1000,height:650}});
 const failures:string[]=[]; p.on('pageerror', e=>failures.push(e.message));
 p.on('response', r=>{if (/\/(mesh|material|cell)\//.test(r.url()) && r.status()>=400) failures.push(`${r.status()} ${r.url()}`)});
 const meshIds=new Set<string>(),cells=new Set<string>();
 const markerMeshes=new Set<string>();
 const triangles=new Map<number,number>();
 const packetReads:Promise<void>[]=[];
 p.on('response',r=>{
   const match=/\/mesh\/(\d+)$/.exec(new URL(r.url()).pathname);
   if (!match||!r.ok()) return;
   packetReads.push((async()=>{
     // Movement can cancel a response before the browser consumes its body.
     const data=await r.body().catch(()=>null); if(!data)return;
     const h=JSON.parse(data.toString('utf8',4,4+data.readUInt32LE(0)));
     if (/[/\\](brake_main|brake_polel|dist_[123])\.mesh$/i.test(h.path)) markerMeshes.add(h.path.split(/[/\\]/).pop().toLowerCase());
     const groupCount=h.groups.reduce((sum:number,g:{count:number})=>sum+g.count,0);
     assert.equal(groupCount,h.indices[1],h.path);
     assert(h.indices[1]>0,h.path);
     triangles.set(Number(match[1]),groupCount/3);
   })());
 });
 p.on('request',r=>{const path=new URL(r.url()).pathname; if(path.startsWith('/mesh/'))meshIds.add(path); if(path.startsWith('/cell/'))cells.add(path)});
 p.on('request',r=>{if(/^\/assets?(?:\/|$)/.test(new URL(r.url()).pathname)) failures.push(r.url())});
 const directory=p.waitForResponse(r=>r.url().endsWith('/venue'));
 await p.goto('http://127.0.0.1:4398/');
 const venue=await (await directory).json();
 const ready=()=>p.waitForFunction(()=>document.querySelector('canvas')?.dataset.streamState==='ready',null,{timeout:120000});
 const state=async()=>p.locator('canvas').evaluate(c=>({...c.dataset}));
 await ready(); await p.getByRole('button',{name:'Play recording'}).waitFor();
 const before=await state();console.log('initial',before,'initial mesh downloads',meshIds.size,'/',venue.meshCount,'cells',cells.size,'/',venue.cells.length);
 async function checkVisible(s:Record<string,string|undefined>) {
   await Promise.all(packetReads);
   let placements=0;
   for(const id of s.streamCells!.split(' ')){
     const b=await(await p.request.get(`http://127.0.0.1:4398/cell/${id}`)).body();
     for(let off=0;off<b.length;){
       const mesh=b.readUInt32LE(off),n=b.readUInt32LE(off+4);
       assert(triangles.has(mesh),`No mesh response for resident asset ${mesh}`);
       placements+=n;off+=8+n*64;
     }
   }
   const status=await p.locator('#status').innerText();
   assert(status.includes(`· ${placements.toLocaleString('en-US')} placements · `),status);
 }
 await checkVisible(before);
 assert(cells.size<=10);
 assert.deepEqual([...markerMeshes].sort(),['brake_main.mesh','brake_polel.mesh','dist_1.mesh','dist_2.mesh','dist_3.mesh']);
 await p.screenshot({path:'test-results/evo-venue-start.png'});
 await p.bringToFront();await p.locator('canvas').focus();
 await p.keyboard.down('s');
 try {
   await p.waitForTimeout(2300);
   const fps=await p.locator('#fps').innerText();
   console.log('Chrome moving render rate:',fps);assert(parseInt(fps)>0,fps);
   await p.waitForFunction(initial=>{
     const data=document.querySelector('canvas')!.dataset;
     return data.streamState==='ready' && initial.split(' ').some(cell=>!data.streamCells!.split(' ').includes(cell));
   },before.streamCells!,{timeout:20000});
 }
 finally {await p.keyboard.up('s')}
 await p.waitForTimeout(350);await ready();
 const after=await state();console.log('distant',after,'visited cells',cells.size);
 assert.notEqual(after.streamCenter,before.streamCenter);
 const tiles=(s:string)=>new Set(s.split(/\s+/).filter(v=>v&&v!=='base'));
 const old=tiles(before.streamCells!),now=tiles(after.streamCells!);
 assert(old.size<=9&&now.size<=9);assert([...old].some(v=>!now.has(v))||[...now].some(v=>!old.has(v)));
 await checkVisible(after);
 await p.locator('canvas').hover();await p.mouse.wheel(0,900);
 await p.waitForFunction(pos=>document.querySelector('canvas')?.dataset.cameraPosition!==pos,after.cameraPosition);
 await ready();const wider=await state();assert.equal(wider.streamCenter,after.streamCenter);
 assert.deepEqual(tiles(wider.streamCells!),now);await checkVisible(wider);
 await p.screenshot({path:'test-results/evo-venue-distant.png'});
 await p.getByRole('button',{name:'Play recording'}).click();await p.waitForFunction(()=>Number(document.querySelector<HTMLInputElement>('#replay input')?.value)>0.3);await p.getByRole('button',{name:'Pause recording'}).click();
 assert.deepEqual(failures,[]);console.log('PASS: braking references loaded, old tiles evicted, zoom stayed bounded, replay advanced.');
} finally {await browser.close();}
