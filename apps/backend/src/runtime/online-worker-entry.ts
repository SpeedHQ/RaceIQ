import { parentPort,workerData } from "node:worker_threads";
import { closeDb } from "@raceiq/db";
import { initDbWorkerConnection } from "@raceiq/db/init";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";
import { claimLocalAccountOwner,getLocalAccountOwner,getLocalGameBindingSnapshot,upsertLocalGameBinding } from "@raceiq/db/local-account-queries";
import { getAcceptedOnlineLap,getOnlineLapUploadStatus,getOnlineLapsToFollow,getOnlineUploadWinnerPage,readOnlineLapUpload,readLapUploadItems,refillOnlineWinners,releaseLocalAccountOwner,reofferOnlineLap,retainOnlineLapRequest,setOnlineLapNextCheck,setOnlineLapRetryAfter,setOnlineLapServerState,settleOnlineLapUpload } from "@raceiq/db/online-upload-queries";
import { prepareOnlineLapRecording } from "@raceiq/backend-core/session-capture/online-recording-producer";
import { resolveOnlinePlatform } from "../integrations/online-platform";
import { buildLocalDriverSummary } from "@raceiq/backend-core/driver-summary/index";
import { validateNativeDriverBinding } from "@raceiq/game-sdk/lap-detection/native-attribution";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { hydrateDiscoveredAcEvoCars, hydrateDiscoveredAcEvoTracks } from "@raceiq/backend-core/db/ac-evo-discovery";
import { listDiscoveredCars } from "@raceiq/db/discovered-cars";
import { listDiscoveredTracks } from "@raceiq/db/discovered-tracks";
import { injectDiscoveredIRacingIdentity } from "@raceiq/game-iracing-metadata/index";
import { injectDiscoveredLMUIdentity } from "@raceiq/game-lmu-metadata/index";
import { configureOnlineRuntime } from "@raceiq/online/server/runtime";
import { createRaceIqOnlineService,type RaceIqOnlineService } from "@raceiq/online/server/service";
import { createOnlineUploadDispatcher } from "@raceiq/online/server/upload-dispatch";
import { createOnlineUploadFollower,createOnlineUploadPass,startOnlineUploadCoordinator } from "@raceiq/online/server/coordinator";
import { notifyOnlineSync } from "@raceiq/online/server/sync-events";
import type { OnlineKeystore,OnlineError } from "@raceiq/online/contracts";
import { initServerGameAdapters } from "../games/init";
import { createOnlineLocalPort } from "@raceiq/online/server/local";
import type { WorkerRequest,WorkerResponse,HostResponse,HostRequest,OnlineHostPort,HostMethod,NativeBindingsChanged } from "@raceiq/online/server/worker-protocol";
import { configureDatabaseWriteWorkerTransport, type WriteLeaseRequest, type WriteLeaseResponse } from "@raceiq/db/write-coordination";

const host=parentPort;
if(!host) throw new Error("Online worker requires a host");
const initialControl:unknown=workerData;
if(!initialControl||typeof initialControl!=="object"||!("nativeSourceRevisionBuffer"in initialControl)||
  !(initialControl.nativeSourceRevisionBuffer instanceof SharedArrayBuffer)||initialControl.nativeSourceRevisionBuffer.byteLength!==Uint32Array.BYTES_PER_ELEMENT)throw new Error("Native control unavailable");
const nativeRevisions=new Uint32Array(initialControl.nativeSourceRevisionBuffer);
const leaseListeners = new Set<(message: WriteLeaseResponse) => void>();
const disconnectLeaseTransport = configureDatabaseWriteWorkerTransport({
  request: (message: WriteLeaseRequest) => host.postMessage(message),
  subscribe(listener) { leaseListeners.add(listener); return () => { leaseListeners.delete(listener); }; },
});
host.on("message", (message: { type: string }) => {
  if (message.type.startsWith("write-lease-")) for (const listener of leaseListeners) listener(message as WriteLeaseResponse);
});
const hostPending=new Map<string,{resolve(value:unknown):void;reject(error:Error):void;timer:ReturnType<typeof setTimeout>}>();
host.on("close", () => {
  for (const listener of leaseListeners) listener({ type: "write-lease-channel-closed", reason: "Online worker lease channel closed" });
  disconnectLeaseTransport();
  for (const pending of hostPending.values()) { clearTimeout(pending.timer); pending.reject(new Error("host_unavailable")); }
  hostPending.clear();
});
function hostRequest<K extends HostMethod>(method:K,...args:Parameters<OnlineHostPort[K]>):ReturnType<OnlineHostPort[K]> {
  const {promise,resolve,reject}=Promise.withResolvers<unknown>();
  const requestId=crypto.randomUUID();
  const timer=setTimeout(()=>{hostPending.delete(requestId);reject(new Error("host_unavailable"));},15_000);
  hostPending.set(requestId,{resolve,reject,timer});
  host!.postMessage({type:"host",requestId,method,args} as HostRequest);
  return promise as ReturnType<OnlineHostPort[K]>;
}
const keystore:OnlineKeystore={
  getSecret:key=>hostRequest("getSecret",key),
  setSecret:(key,value)=>hostRequest("setSecret",key,value),
};
const start = async (): Promise<void> => {
const platform=resolveOnlinePlatform();
configureOnlineRuntime({resolveDataDir});
await initDbWorkerConnection();
initGameAdapters(featureFlags());
initServerGameAdapters(featureFlags());
await hydrateDiscoveredAcEvoCars();
await hydrateDiscoveredAcEvoTracks();
const [iracingCars,iracingTracks,lmuCars,lmuTracks]=await Promise.all([listDiscoveredCars("iracing"),listDiscoveredTracks("iracing"),listDiscoveredCars("lmu"),listDiscoveredTracks("lmu")]);
injectDiscoveredIRacingIdentity(iracingCars,iracingTracks);
injectDiscoveredLMUIdentity(lmuCars,lmuTracks);
let activeUploadAccount:string|null=null;
let activeUploadLapId:number|null=null;
let lastUploadError:OnlineError|null=null;
let lastUploadErrorAccount:string|null=null;
const service:RaceIqOnlineService=createRaceIqOnlineService({keystore,
  async getUploadStatus(accountId){
    return {...await getOnlineLapUploadStatus(accountId),inFlight:activeUploadAccount===accountId&&activeUploadLapId!==null?1:0,
      lastError:lastUploadErrorAccount===accountId?lastUploadError:null};
  },
  ...(platform.kind==="disabled"?{onlineDisabled:true}:{baseUrl:platform.baseUrl}),
  ...(platform.kind==="local"?{fetch:platform.fetch}:{}),
  ...(platform.kind==="production"?{signInOrigin:platform.signInOrigin}:{}),
  async onAccountConnected(userId,isCurrent){await claimLocalAccountOwner(userId,{isCurrent});},
  getAccountOwner:getLocalAccountOwner,
  onAccountDeleted:releaseLocalAccountOwner,
});
let nativeSourceRevision=Atomics.load(nativeRevisions,0);
function acceptNativeRevision(revision:number){
  if(revision!==nativeSourceRevision&&revision===Atomics.load(nativeRevisions,0)){nativeSourceRevision=revision;service.invalidateSourceBindings();}
}
const local=createOnlineLocalPort(service,{
  async listCandidates(){const snapshot=await hostRequest("listDriverBindingCandidates");acceptNativeRevision(snapshot.sourceRevision);return snapshot;},
  async resolveCandidate(candidateId,expectedBindingRevision){
    const proof=await hostRequest("resolveDriverBindingCandidate",candidateId,expectedBindingRevision);
    if(proof)acceptNativeRevision(proof.sourceRevision);
    return proof;
  },
  isCurrent:proof=>proof.sourceRevision===Atomics.load(nativeRevisions,0)&&Number.isFinite(Date.parse(proof.expiresAt))&&Date.parse(proof.expiresAt)>Date.now(),
  consumeCandidate:proof=>hostRequest("consumeDriverBindingCandidate",proof.candidateId,proof.sourceRevision),
},{
  readLapUploadItems,
  getAcceptedOnlineLap,
  setOnlineLapServerState,
  getLocalAccountOwner,
  getLocalGameBindingSnapshot,
  upsertLocalGameBinding,
  validateNativeDriverBinding,
});
let stopping=false;
const isUploadContextCurrent:RaceIqOnlineService["isUploadContextCurrent"]=context=>!stopping&&service.isUploadContextCurrent(context);
const uploads=startOnlineUploadCoordinator({
  getUploadContext:()=>service.getUploadContext(),
  isUploadContextCurrent,
  scan:createOnlineUploadPass({
    refillOnlineWinners,getOnlineUploadWinnerPage,isUploadContextCurrent,
    dispatch:createOnlineUploadDispatcher({
      getContext:()=>service.getUploadContext(),
      isAuthorized:isUploadContextCurrent,
      prepareRecording:prepareOnlineLapRecording,
      sendLap:(input,context,mayStart)=>service.sendLap(input,context,mayStart),
    },{readOnlineLapUpload,retainOnlineLapRequest,settleOnlineLapUpload,setOnlineLapRetryAfter}),
    onAttempt(context,lapId,result){
      activeUploadAccount=result?null:context.accountId;
      activeUploadLapId=result?null:lapId;
      if(!result||result.status==="skipped"||result.status==="paused")return;
      lastUploadError=result.error;
      lastUploadErrorAccount=context.accountId;
    },
  }),
  follow:createOnlineUploadFollower({
    getAccountContext:()=>service.getAccountContext(),
    isAccountContextCurrent:context=>!stopping&&service.isAccountContextCurrent(context),
    getUpload:(uploadId,context)=>service.getUpload(uploadId,context),
    getOnlineLapsToFollow,setOnlineLapServerState,setOnlineLapNextCheck,reofferOnlineLap,
  }),
});
let stopPromise:Promise<void>|null=null;
const inFlight = new Set<Promise<void>>();
function stop():Promise<void>{
  stopPromise??=(async()=>{
    stopping=true;service.stopAdmission();notifyOnlineSync();
    const coordinators = await Promise.allSettled([uploads.stop(),...inFlight]);
    try { closeDb(); }
    finally { disconnectLeaseTransport(); }
    const failures = coordinators.filter(result => result.status === "rejected");
    if (failures.length) throw new AggregateError(failures.map(result => result.reason), "Online worker shutdown failed");
  })();
  return stopPromise;
}
host.on("close", () => { void stop().catch(cause => console.error("[OnlineWorker] Shutdown failed:", cause)); });
type LocalWorkerRequest=Extract<WorkerRequest,{method:"getDriverBindings"|"setDriverBinding"|"getUploads"|"removeSharedLap"|"getLocalSummary"|"wake"|"stop"}>;
function dispatchLocal(request:LocalWorkerRequest):unknown{
  switch(request.method){
    case "getDriverBindings":return local.getDriverBindings(...request.args);
    case "setDriverBinding":return local.setDriverBinding(...request.args);
    case "getUploads":return local.getUploads(...request.args);
    case "removeSharedLap":return local.removeSharedLap(...request.args);
    case "getLocalSummary":return buildLocalDriverSummary(...request.args);
    case "wake":notifyOnlineSync();return;
    case "stop":return stop();
    default:{const exhaustive:never=request;throw new Error(String(exhaustive));}
  }
}
async function dispatch(request:WorkerRequest):Promise<unknown>{
  if(stopping&&request.method!=="stop")throw new Error("service_unavailable");
  switch(request.method){
    case "getState":return service.getState(...request.args);
    case "connect":return service.connect(...request.args);
    case "beginDashboardSignIn":return service.beginDashboardSignIn(...request.args);
    case "completeDashboardSignIn":return service.completeDashboardSignIn(...request.args);
    case "consumeDashboardSignIn":return service.consumeDashboardSignIn(...request.args);
    case "cancelDashboardSignIn":return service.cancelDashboardSignIn(...request.args);
    case "cancelSignIn":return service.cancelSignIn(...request.args);
    case "acceptConsent":return service.acceptConsent(...request.args);
    case "setPreferences":return service.setPreferences(...request.args);
    case "setDisplayName":return service.setDisplayName(...request.args);
    case "exportAccount":return service.exportAccount(...request.args);
    case "deleteAccount":return service.deleteAccount(...request.args);
    case "signOut":return service.signOut(...request.args);
    case "handleAuthCallback":return service.handleAuthCallback(...request.args);
    default:return dispatchLocal(request);
  }
}
host.on("message",(message:WorkerRequest|HostResponse|NativeBindingsChanged)=>{
  if(message.type==="native-bindings-changed"){
    acceptNativeRevision(message.sourceRevision);
    return;
  }
  if(message.type==="host-response"){
    const pending=hostPending.get(message.requestId);if(!pending)return;
    hostPending.delete(message.requestId);clearTimeout(pending.timer);
    if(message.ok)pending.resolve(message.value);else pending.reject(new Error("keystore_unavailable"));
    return;
  }
  if(message.type!=="request")return;
  const response = dispatch(message).then(value=>{
    host.postMessage({type:"response",requestId:message.requestId,ok:true,value} satisfies WorkerResponse);
    if(message.method==="stop")host.close();
  },cause=>{
    const code=cause instanceof Error&&"code"in cause&&cause.code==="building"?"building":cause instanceof Error&&"code"in cause&&cause.code==="stale_state"?"stale_state":"service_unavailable";
    const error:Extract<WorkerResponse,{ok:false}>["error"]=code==="building"?{code:"building",retryable:true,retryAfter:null}:{code,retryable:code!=="stale_state",retryAfter:null};
    host.postMessage({type:"response",requestId:message.requestId,ok:false,error,status:code==="building"?202:code==="stale_state"?409:503} satisfies WorkerResponse);
    if(message.method==="stop")host.close();
  });
  if (message.method !== "stop") inFlight.add(response);
  void response.then(() => { inFlight.delete(response); }, cause => {
    inFlight.delete(response);
    console.error("[OnlineWorker] Response channel failed:", cause);
  });
});
for(const handle of [uploads])void handle.completion.catch(()=>{
  if(!stopping){service.stopAdmission();host.postMessage({type:"fatal"});}
});
await uploads.ready;
host.postMessage({type:"ready"});
};

// Finish module evaluation before initialization waits on parent SQL replies.
void start().catch((cause) => {
  console.error("[OnlineWorker] Initialization failed:", cause);
  host.postMessage({ type: "fatal" });
});
