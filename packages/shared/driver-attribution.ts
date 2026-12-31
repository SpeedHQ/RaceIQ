import type { GameId } from "./games/ids";

type DriverAttribution = "Self" | "Other" | "Unknown";
export type LapDriverAttribution = DriverAttribution | "Mixed";

/** Measured duration allocation; source-clock coverage stays distinct from raw elapsed time. */
export interface DriverDurationAttribution {
  selfSeconds: number;
  otherSeconds: number;
  unknownSeconds: number;
  selfObserved: boolean;
  coverage: "complete" | "partial" | "unavailable";
}

export interface NativeDriverSourceCapability {
  gameId: GameId;
  source: string;
  nativeActorEvidence: string | null;
  stintBoundaryEvidence: string | null;
  limitation: string;
}

/** Native actor token and source clock; never a display name or car/player slot. */
export interface NativeDriverActor {
  gameId: GameId;
  source: string;
  actorId: string;
  /** Session IDs must be rebound each session; installation IDs may be bound globally. */
  bindingScope: "session" | "installation";
  sessionId: string;
  clockDomain: string;
  observedAtMs: number;
  /** Earliest source-clock expiry when native evidence components have different cadences. */
  evidenceExpiresAtMs?: number;
}

/** Local native-actor binding data; transport contracts re-export this shape. */
export interface GameIdentityBinding {
  id: string;
  gameId: string;
  sourceKind: string;
  nativeIdentity: string;
  confirmation: "native_verified" | "user_confirmed";
  revision: number;
}

/** Immutable local binding captured with source evidence; remote registration revisions are separate. */
export interface CapturedDriverBinding {
  readonly id: string;
  readonly gameId: GameId;
  readonly sourceKind: string;
  readonly nativeIdentity: string;
  readonly confirmation: "native_verified" | "user_confirmed";
  readonly revision: number;
}

interface ResolvedDriverAttribution {
  attribution: DriverAttribution;
  bindingRevision: number | null;
  bindingSnapshot?: CapturedDriverBinding;
}

/** Confirmed relationship between one native actor and this installation user. */
export interface DriverActorBinding {
  gameId: GameId;
  source: string;
  actorId: string;
  /** Session scope for source IDs that are not stable across sessions. */
  sessionId?: string;
  revision: number;
  snapshot?: CapturedDriverBinding;
}

/** Portable source-clock interval; actor may be absent while source/session provenance remains. */
export interface DriverAttributionStint {
  gameId: GameId;
  source: string;
  sessionId: string;
  startMs: number;
  endMs: number | null;
  /** Last source-clock time covered by fresh evidence. */
  evidenceValidUntilMs: number;
  clockDomain: string;
  actor: NativeDriverActor | null;
  attribution: DriverAttribution;
  bindingRevision: number | null;
  /** Original descriptor/confirmation survives replacement of the current per-game binding row. */
  bindingSnapshot?: CapturedDriverBinding;
}

interface DriverAttributionObservation {
  actor: NativeDriverActor | null;
  gameId: GameId;
  source: string;
  sessionId: string;
  clockDomain: string;
  observedAtMs: number;
  bindings: readonly DriverActorBinding[];
  maxAgeMs: number;
}

interface DriverAttributionStintInput extends DriverAttributionObservation {
  startMs: number;
  endMs: number | null;
  evidenceValidUntilMs: number;
}

function matchesCapturedBinding(snapshot: CapturedDriverBinding, gameId: GameId, source: string, revision: number | null): boolean {
  return snapshot !== null && typeof snapshot === "object" && typeof snapshot.id === "string" && snapshot.id.length > 0 &&
    snapshot.gameId === gameId && snapshot.sourceKind === source &&
    typeof snapshot.nativeIdentity === "string" && snapshot.nativeIdentity.length > 0 &&
    (snapshot.confirmation === "native_verified" || snapshot.confirmation === "user_confirmed") &&
    Number.isSafeInteger(snapshot.revision) && snapshot.revision > 0 && snapshot.revision === revision;
}

type ObservedSource = Pick<DriverAttributionObservation, "gameId" | "source" | "sessionId" | "clockDomain">;

function matchesObservedSource(actor: NativeDriverActor, { gameId, source, sessionId, clockDomain }: ObservedSource): boolean {
  return !!gameId && actor.gameId === gameId && !!source && actor.source === source &&
    !!sessionId && actor.sessionId === sessionId && !!clockDomain && actor.clockDomain === clockDomain;
}

function hasFreshActorEvidence(actor: NativeDriverActor, observedAtMs: number, maxAgeMs: number): boolean {
  if (!Number.isFinite(observedAtMs) || !Number.isFinite(maxAgeMs) || maxAgeMs < 0) return false;
  if (!Number.isFinite(actor.observedAtMs) || actor.observedAtMs > observedAtMs ||
      observedAtMs - actor.observedAtMs > maxAgeMs) return false;
  return actor.evidenceExpiresAtMs === undefined ||
    (Number.isFinite(actor.evidenceExpiresAtMs) && observedAtMs <= actor.evidenceExpiresAtMs);
}

/** The single valid binding for the actor's source and session; several candidates are ambiguous. */
function findActorBinding(actor: NativeDriverActor, bindings: readonly DriverActorBinding[]): DriverActorBinding | null {
  let binding: DriverActorBinding | null = null;
  for (const candidate of bindings) {
    if (candidate.gameId !== actor.gameId || candidate.source !== actor.source ||
        (candidate.sessionId !== undefined && candidate.sessionId !== actor.sessionId) ||
        (actor.bindingScope === "session" && candidate.sessionId !== actor.sessionId)) continue;
    if (binding) return null;
    binding = candidate;
  }
  if (!binding || !binding.actorId || !Number.isInteger(binding.revision) || binding.revision < 1) return null;
  return binding;
}

/** Missing, stale, invalid, unbound, or conflicting facts stay Unknown. */
export function resolveDriverAttribution(
  observation: DriverAttributionObservation,
): ResolvedDriverAttribution {
  const { actor, gameId, source, observedAtMs, bindings, maxAgeMs } = observation;
  if (!actor || !actor.actorId || !matchesObservedSource(actor, observation) || !hasFreshActorEvidence(actor, observedAtMs, maxAgeMs) ||
      (actor.bindingScope !== "session" && actor.bindingScope !== "installation")) {
    return { attribution: "Unknown", bindingRevision: null };
  }
  const binding = findActorBinding(actor, bindings);
  if (!binding) return { attribution: "Unknown", bindingRevision: null };
  if (binding.snapshot && !matchesCapturedBinding(binding.snapshot, gameId, source, binding.revision)) {
    return { attribution: "Unknown", bindingRevision: null };
  }
  return {
    attribution: binding.actorId === actor.actorId ? "Self" : "Other",
    bindingRevision: binding.revision,
    ...(binding.snapshot ? { bindingSnapshot: binding.snapshot } : {}),
  };
}

/** Capture one validated source observation as portable attribution evidence. */
export function makeDriverAttributionStint(
  input: DriverAttributionStintInput,
): DriverAttributionStint {
  const resolved = resolveDriverAttribution(input);
  return {
    gameId: input.gameId,
    source: input.source,
    sessionId: input.sessionId,
    startMs: input.startMs,
    endMs: input.endMs,
    evidenceValidUntilMs: input.evidenceValidUntilMs,
    clockDomain: input.clockDomain,
    actor: input.actor,
    ...resolved,
  };
}

function hasValidStintSource(stint: DriverAttributionStint): boolean {
  if (!stint.gameId || !stint.source || !stint.sessionId || !stint.clockDomain || !Number.isFinite(stint.startMs)) return false;
  if (stint.endMs !== null && (!Number.isFinite(stint.endMs) || stint.endMs <= stint.startMs)) return false;
  return !stint.bindingSnapshot || matchesCapturedBinding(stint.bindingSnapshot, stint.gameId, stint.source, stint.bindingRevision);
}

function hasValidStintActor(stint: DriverAttributionStint): boolean {
  const { actor, bindingRevision } = stint;
  if (stint.attribution !== "Unknown" && (!actor || typeof bindingRevision !== "number" ||
      !Number.isInteger(bindingRevision) || bindingRevision < 1)) return false;
  return !actor || (matchesObservedSource(actor, stint) && !!actor.actorId && Number.isFinite(actor.observedAtMs) &&
    (actor.bindingScope === "session" || actor.bindingScope === "installation"));
}

interface LapInterval { startMs: number; endMs: number; clockDomain: string }

interface LapCoverage {
  coveredUntil: number;
  first: DriverAttributionStint | null;
  sawSelf: boolean;
  sawOther: boolean;
  sawActorSwap: boolean;
}

function continuesCoverage(stint: DriverAttributionStint, endMs: number, coveredUntil: number, lap: LapInterval): boolean {
  if (stint.clockDomain !== lap.clockDomain || stint.startMs > coveredUntil || endMs <= coveredUntil) return false;
  if (stint.startMs < coveredUntil && coveredUntil !== lap.startMs) return false;
  return Number.isFinite(stint.evidenceValidUntilMs) && stint.evidenceValidUntilMs >= Math.min(lap.endMs, endMs);
}

/** False when the stint leaves a gap, changes source, or does not know its driver. */
function extendCoverage(coverage: LapCoverage, stint: DriverAttributionStint, lap: LapInterval): boolean {
  const endMs = stint.endMs ?? lap.endMs;
  if (stint.attribution === "Unknown" || !continuesCoverage(stint, endMs, coverage.coveredUntil, lap)) return false;
  coverage.first ??= stint;
  const { first } = coverage;
  if (first.gameId !== stint.gameId || first.source !== stint.source || first.sessionId !== stint.sessionId) return false;
  coverage.sawActorSwap ||= first.actor!.actorId !== stint.actor!.actorId;
  coverage.sawSelf ||= stint.attribution === "Self";
  coverage.sawOther ||= stint.attribution === "Other";
  coverage.coveredUntil = Math.min(lap.endMs, endMs);
  return true;
}

function coveredAttribution({ sawSelf, sawOther, sawActorSwap }: LapCoverage): LapDriverAttribution {
  if (sawActorSwap || (sawSelf && sawOther)) return "Mixed";
  if (sawSelf) return "Self";
  return sawOther ? "Other" : "Unknown";
}

/** Classify complete lap interval; invalid clocks, gaps, overlaps, or Unknown remain Unknown. */
export function classifyLapAttribution(
  stints: readonly DriverAttributionStint[],
  lapStartMs: number,
  lapEndMs: number,
  clockDomain: string,
): LapDriverAttribution {
  if (!clockDomain || !Number.isFinite(lapStartMs) || !Number.isFinite(lapEndMs) || lapEndMs <= lapStartMs) {
    return "Unknown";
  }
  const lap: LapInterval = { startMs: lapStartMs, endMs: lapEndMs, clockDomain };
  const coverage: LapCoverage = { coveredUntil: lapStartMs, first: null, sawSelf: false, sawOther: false, sawActorSwap: false };
  for (const stint of stints) {
    if (!hasValidStintSource(stint) || !hasValidStintActor(stint)) return "Unknown";
    if (stint.endMs !== null && stint.endMs <= lapStartMs) continue;
    if (stint.startMs >= lapEndMs || !extendCoverage(coverage, stint, lap)) return "Unknown";
    if (coverage.coveredUntil >= lapEndMs) return coveredAttribution(coverage);
  }
  return "Unknown";
}

/** Whole logical lap is eligible for personal completion/upload only as Self. */
export function isWholeLapSelf(
  stints: readonly DriverAttributionStint[],
  lapStartMs: number,
  lapEndMs: number,
  clockDomain: string,
): boolean {
  return classifyLapAttribution(stints, lapStartMs, lapEndMs, clockDomain) === "Self";
}
