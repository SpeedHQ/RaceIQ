import { getIRacingSvgTrackMap } from "/Users/acoop/orca/workspaces/RaceIQ/central-track-boundary-provider-with-per-game-ad/packages/game-iracing/src/track-map";
import { readFileSync, writeFileSync } from "fs";
const rows = readFileSync("packages/game-iracing-metadata/src/tracks.csv","utf8").split("\n").slice(1);
const out:any[]=[];
for (const r of rows){ const c=r.split(","); const id=Number(c[0]); if(!id) continue;
  const m:any = await getIRacingSvgTrackMap(id); if(!m) continue; out.push({id,row:r,keys:Object.keys(m),pts:(m.points??m.centerline??[]).map((p:any)=>[p.x,p.z])}); }
writeFileSync("/tmp/ir.json",JSON.stringify(out));
console.log(out.length, out[0]?.keys);
