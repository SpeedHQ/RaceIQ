import { replayRoutes } from "./src/routes/dev/replay-routes";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { initServerGameAdapters } from "./src/games/init";
initServerGameAdapters();
let ids: string[] = []; let n=0; let live=0; let dirs=0; const ms:number[]=[];
const o=wsManager.publishTelemetry.bind(wsManager);
(wsManager as unknown as {publishTelemetry:(p:unknown)=>void}).publishTelemetry=(p)=>{
 const q=p as {schema?:{definitions?:{semanticId:string}[]};frame?:{values:unknown[];context?:{gapTrend?:{state:string;ahead?:{direction:unknown};behind?:{direction:unknown}}}}};
 if(q.schema?.definitions) ids=q.schema.definitions.map(d=>d.semanticId);
 if(q.frame){n++; if(n%100===1){const a=q.frame.values[ids.indexOf("timing.gap-ahead-ms")],b=q.frame.values[ids.indexOf("timing.gap-behind-ms")];console.log("GAP",n,JSON.stringify(a),JSON.stringify(b));}
 const t=q.frame.context?.gapTrend; if(t?.state==="live")live++; if(t?.ahead?.direction||t?.behind?.direction)dirs++;}
 o(p as never);};
const t0=Date.now();
await replayRoutes.request(`/api/dev/replay/session-ac-evo-mid-2026-04-21T20-24-34-810Z?packets=600&intervalMs=35`,{method:"POST"});
console.log("RES",{n,live,dirs,sec:(Date.now()-t0)/1000});process.exit(0);
