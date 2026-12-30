import type { RaceIqOnlinePort,OnlineLocalPort,DriverSummaryResponse,OnlineError,OnlineKeystore,GameIdentityCandidate } from "../contracts/index";
import type { DashboardRequest } from "@raceiq/shared/racing/sessions/dashboard";

export const ONLINE_SESSION_SECRET = "raceiq-online-session";
/** Sign-in of the server used before the leaderboard Worker. Only ever emptied, never read or sent. */
export const OLD_ONLINE_SESSION_SECRET = "raceiq-online-refresh";
export const SIGN_IN_RESULT_PARAMETERS = ["code", "state", "error"];

/** The leaderboard server only sends the browser back to a page on this PC. */
export function isSupportedReturnAddress(address: string): boolean {
  const url = URL.parse(address);
  return url !== null && url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port !== ""
    && !url.username && !url.password && !url.hash && !SIGN_IN_RESULT_PARAMETERS.some((key) => url.searchParams.has(key));
}

export interface DashboardSignInInput { callbackUrl: string }
export interface DashboardSignInAttempt { attemptId: string; authorizationUrl: string; expiresAt: number }
export interface DashboardSignInCompletion { userId: string }
export interface OnlineWorkerPort extends RaceIqOnlinePort, OnlineLocalPort {
  beginDashboardSignIn(input: DashboardSignInInput): Promise<DashboardSignInAttempt>;
  /** Also releases this PC when the server confirms that its owner, another account, is deleted. */
  completeDashboardSignIn(input: { attemptId: string; callbackUrl: string }): Promise<DashboardSignInCompletion>;
  consumeDashboardSignIn(input: { attemptId: string }): Promise<DashboardSignInCompletion>;
  cancelDashboardSignIn(input: { attemptId: string }): Promise<void>;
  handleAuthCallback(url: string): Promise<boolean>;
  handleChannelCallback(url: string): Promise<boolean>;
  getLocalSummary(input: DashboardRequest): Promise<DriverSummaryResponse>;
  wake(): Promise<void>;
  stop(): Promise<void>;
}
export type WorkerMethod = keyof OnlineWorkerPort;
export type WorkerRequest = { [K in WorkerMethod]: {
  type: "request"; requestId: string; method: K; args: Parameters<OnlineWorkerPort[K]>;
} }[WorkerMethod];
export type WorkerResponse = { type: "response"; requestId: string } & (
  { ok: true; value: unknown } | { ok: false; error: OnlineError | {code:"building";retryable:true;retryAfter:null}; status: number }
);
export interface NativeBindingProof {
  candidateId:string;gameId:string;sourceKind:string;nativeIdentity:string;expiresAt:string;
  bindingRevision:number;sourceRevision:number;
}
export interface NativeBindingCandidateSnapshot {sourceRevision:number;candidates:GameIdentityCandidate[]}
export interface NativeBindingHostControl {
  readonly sourceRevisionBuffer:SharedArrayBuffer;
  listCandidates():Promise<NativeBindingCandidateSnapshot>;
  resolveCandidate(candidateId:string,expectedBindingRevision:number):Promise<NativeBindingProof|null>;
  consumeCandidate(candidateId:string,sourceRevision:number):Promise<void>;
  subscribeChanges(listener:(sourceRevision:number)=>void):()=>void;
}
export interface OnlineWorkerData {nativeSourceRevisionBuffer:SharedArrayBuffer}
export interface OnlineHostPort extends OnlineKeystore {
  isSessionSourceMutationActive(sessionId: number): Promise<boolean>;
  listDriverBindingCandidates():Promise<NativeBindingCandidateSnapshot>;
  resolveDriverBindingCandidate(candidateId:string,expectedBindingRevision:number):Promise<NativeBindingProof|null>;
  consumeDriverBindingCandidate(candidateId:string,sourceRevision:number):Promise<void>;
}
export type HostMethod=keyof OnlineHostPort;
export type HostRequest = {[K in HostMethod]:{type:"host";requestId:string;method:K;args:Parameters<OnlineHostPort[K]>}}[HostMethod];
export type HostResponse = { type: "host-response"; requestId: string } & (
  { ok: true; value: unknown } | { ok: false }
);
export type NativeBindingsChanged = {type:"native-bindings-changed";sourceRevision:number};
export class OnlineWorkerUnavailable extends Error {
  readonly code = "service_unavailable";
  readonly status = 503;
  constructor() { super("Online worker unavailable"); }
}
