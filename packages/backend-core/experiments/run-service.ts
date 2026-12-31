import {
  assignUnassignedLaps,
  type ExperimentRunPatch,
  type ExperimentRunRow,
  getLapsInRun,
  getLapsOfVersion,
  getOpenRun,
  getRecentLapTime,
  getRun,
  getRunExperiment,
  getRunLap,
  getRunSession,
  getRunVersion,
  hasLapInOuting,
  insertRun,
  setExperimentIdentity,
  updateRun,
} from "@raceiq/db/experiment-run-queries";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import {
  EXPERIMENT_RUN_UPDATED,
  type ExperimentRunErrorCode,
  type ExperimentRunView,
  type RunEndReason,
  type RunGameId,
  type RunState,
  type RunVerdict,
  suggestedTargetLaps,
} from "@raceiq/shared/racing/experiments/run";
import { parseTestChanges } from "@raceiq/shared/racing/experiments/test-changes";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { Data, Effect } from "effect";
import { wsManager } from "../runtime/websocket-manager";
import { isCountedLap, isSessionTypeAllowed, isUnknownSessionType, lapRejectReason, type RunLapFacts } from "./lap-rules";
import { continuesDrive, type DrivePosition, type PitMove, PitSignal, type Trip } from "./live-drive";
import { type ExperimentRunEvent, publishExperimentRunEvent } from "./run-events";

interface OpenRunSummary {
  id: number;
  experimentId: number;
  experimentName: string;
}

export class ExperimentRunError extends Data.TaggedError("ExperimentRunError")<{
  code: ExperimentRunErrorCode;
  run?: OpenRunSummary;
}> {}

export interface LiveSessionIdentity {
  sessionId: number;
  gameId: string;
  carId: string;
  trackId: string;
}

type ExperimentRunComparator = (
  experimentId: number,
  comparedVersionId: number,
  versionId: number,
) => Promise<{ verdict: RunVerdict; deltaSec: number | null }>;

/** Takes over publication and live-session tracking from a thread that only reads the game. */
interface ExperimentRunForwarder {
  publish(runId: number, kind: ExperimentRunEventKind): void;
  liveSessionChanged(session: LiveSessionIdentity | null): void;
  inPitsChanged(inPits: boolean | null): void;
}

type ExperimentRow = NonNullable<Awaited<ReturnType<typeof getRunExperiment>>>;
type VersionRow = NonNullable<Awaited<ReturnType<typeof getRunVersion>>>;
export type ExperimentRunEventKind = Exclude<ExperimentRunEvent["kind"], "setup-found">;
type RunLapRow = Awaited<ReturnType<typeof getLapsInRun>>[number];

const HEAD_SYNC_INTERVAL_MS = 1_000;

let compare: ExperimentRunComparator | null = null;
let forwarder: ExperimentRunForwarder | null = null;
let live: LiveSessionIdentity | null = null;
let published: ExperimentRunView | null = null;
let publishing: Promise<void> = Promise.resolve();
/** Latest trip of each session recorded from the running game. Imported or re-read recordings are never in here. */
const liveTrips = new Map<number, Trip>();
let currentTrip: Trip | null = null;
let drive: DrivePosition | null = null;
let pitSignal = new PitSignal();
let inPits: boolean | null = null;

export function setExperimentRunComparator(comparator: ExperimentRunComparator | null): void {
  compare = comparator;
}

export function setExperimentRunForwarder(next: ExperimentRunForwarder | null): void {
  forwarder = next;
}

/** Follows a session read on another thread, which also applies its effect on the open run. */
export function mirrorLiveSession(session: LiveSessionIdentity | null): void {
  live = session;
}

export function mirrorInPits(next: boolean | null): void {
  inPits = next;
}

function reportInPits(next: boolean | null): void {
  if (inPits === next) return;
  inPits = next;
  forwarder?.inPitsChanged(next);
}

function followSession(session: LiveSessionIdentity | null): void {
  live = session;
  forwarder?.liveSessionChanged(session);
}

const io = <A>(operation: () => Promise<A>) => Effect.promise(operation);
const write = <A>(operation: () => Promise<A>) => io(() => withDatabaseWrite(operation, undefined, "experiment.run"));

function needsSetup(gameId: string, version: VersionRow | null): boolean {
  return gameId !== "f1-2025" && version?.kind === "setup" && !!version.setupPath;
}

function activeState(run: ExperimentRunRow, gameId: string, version: VersionRow | null): RunState {
  return needsSetup(gameId, version) && !run.setupConfirmedAt ? "waiting-setup" : "recording";
}

function sameCar(gameId: string, carId: string, otherCarId: string): boolean {
  return carId === otherCarId || (tryGetServerGame(gameId)?.isSameCar?.(carId, otherCarId) ?? false);
}

function identityConflicts(experiment: ExperimentRow, identity: LiveSessionIdentity): boolean {
  return identity.gameId !== experiment.gameId ||
    (!!identity.carId && !!experiment.carId && !sameCar(identity.gameId, identity.carId, experiment.carId)) ||
    (!!identity.trackId && !!experiment.trackId && identity.trackId !== experiment.trackId);
}

function identityMatches(experiment: ExperimentRow, identity: { gameId: string; carId: string; trackId: string }): boolean {
  return !!identity.carId && !!identity.trackId && identity.gameId === experiment.gameId &&
    !!experiment.carId && sameCar(identity.gameId, identity.carId, experiment.carId) && identity.trackId === experiment.trackId;
}

function cleanLapCount(run: ExperimentRunRow, runLaps: RunLapRow[]): number {
  return runLaps.filter((lap) => lap.experimentVersionId === run.versionId && isCountedLap(lap)).length;
}

async function countCleanLaps(run: ExperimentRunRow): Promise<number> {
  return cleanLapCount(run, await getLapsInRun(run.id));
}

async function bestLapSec(versionId: number): Promise<number | null> {
  let best: number | null = null;
  for (const lap of await getLapsOfVersion(versionId)) {
    if (isCountedLap(lap) && (best === null || lap.lapTime < best)) best = lap.lapTime;
  }
  return best;
}

async function verdictPatch(run: ExperimentRunRow): Promise<ExperimentRunPatch> {
  const version = run.versionId === null ? null : await getRunVersion(run.versionId);
  if (!version?.parentVersionId || !compare) return { verdict: null, verdictDeltaSec: null };
  try {
    const result = await compare(run.experimentId, version.parentVersionId, version.id);
    return { verdict: result.verdict, verdictDeltaSec: result.deltaSec };
  } catch (error) {
    console.error(`[Experiments] Comparison failed for run ${run.id}:`, error);
    return { verdict: null, verdictDeltaSec: null };
  }
}

function fileName(filePath: string | null): string | null {
  return filePath ? filePath.slice(Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\")) + 1) : null;
}

async function versionView(version: VersionRow): Promise<NonNullable<ExperimentRunView["version"]>> {
  return {
    id: version.id,
    label: version.label,
    kind: version.kind === "drill" ? "drill" : "setup",
    setupFileName: fileName(version.setupPath),
    bestLapSec: await bestLapSec(version.id),
  };
}

function outingViews(run: ExperimentRunRow, runLaps: RunLapRow[]): ExperimentRunView["outings"] {
  const outings = new Map<number, ExperimentRunView["outings"][number]>();
  for (const lap of runLaps) {
    if (lap.experimentVersionId !== run.versionId || lap.experimentOuting === null) continue;
    let outing = outings.get(lap.experimentOuting);
    if (!outing) outings.set(lap.experimentOuting, outing = { number: lap.experimentOuting, cleanLaps: 0, lapCount: 0, bestLapSec: null });
    outing.lapCount++;
    if (!isCountedLap(lap)) continue;
    outing.cleanLaps++;
    outing.bestLapSec = Math.min(outing.bestLapSec ?? lap.lapTime, lap.lapTime);
  }
  return [...outings.values()].sort((a, b) => a.number - b.number);
}

function lastLapView(run: ExperimentRunRow, last: NonNullable<Awaited<ReturnType<typeof getRunLap>>>): NonNullable<ExperimentRunView["lastLap"]> {
  return {
    id: last.id,
    lapTimeSec: last.lapTime,
    counted: run.lastLapReason === null && last.experimentRunId === run.id && last.experimentVersionId === run.versionId,
    reason: run.lastLapReason,
  };
}

function changeViews(version: VersionRow | null): ExperimentRunView["changes"] {
  return parseTestChanges(version?.appliedChanges).map((change) => change.kind === "drill"
    ? { label: change.title, from: null, to: change.instruction }
    : { label: change.component, from: String(change.from), to: String(change.to) });
}

function unassignedLapIds(run: ExperimentRunRow, runLaps: RunLapRow[]): number[] {
  return run.versionId === null ? [] : runLaps.filter((lap) => lap.experimentVersionId === null).map((lap) => lap.id);
}

async function viewVersions(run: ExperimentRunRow): Promise<{ version: VersionRow | null; parent: VersionRow | null }> {
  const version = run.versionId === null ? null : await getRunVersion(run.versionId);
  const parent = version?.parentVersionId ? await getRunVersion(version.parentVersionId) : null;
  return { version, parent };
}

async function buildView(runId: number): Promise<ExperimentRunView | null> {
  const run = await getRun(runId);
  if (!run) return null;
  const experiment = await getRunExperiment(run.experimentId);
  if (!experiment) return null;
  const { version, parent } = await viewVersions(run);
  const runLaps = await getLapsInRun(run.id);
  const last = run.lastLapId === null ? null : await getRunLap(run.lastLapId);
  return {
    id: run.id,
    revision: run.revision,
    experimentId: experiment.id,
    experimentName: experiment.name,
    gameId: experiment.gameId as RunGameId,
    version: version && await versionView(version),
    comparedVersion: parent && { id: parent.id, label: parent.label, bestLapSec: await bestLapSec(parent.id) },
    state: run.state,
    pauseReason: run.pauseReason,
    endReason: run.endReason,
    targetLaps: run.targetLaps,
    cleanLaps: cleanLapCount(run, runLaps),
    outing: run.outing,
    inPits: live && inPits,
    outings: outingViews(run, runLaps),
    unassignedLapIds: unassignedLapIds(run, runLaps),
    lastLap: last && lastLapView(run, last),
    changes: changeViews(version),
    verdict: run.verdict,
    verdictDeltaSec: run.verdictDeltaSec,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
  };
}

function send(run: ExperimentRunView, kind: ExperimentRunEventKind): void {
  published = run;
  wsManager.broadcastNotification({ type: EXPERIMENT_RUN_UPDATED, run });
  publishExperimentRunEvent({ kind, run });
}

/** Call only after the change is committed. Publications leave in commit order, and an ended run once. */
export function publishExperimentRun(runId: number, kind: ExperimentRunEventKind): Promise<void> {
  if (forwarder) {
    forwarder.publish(runId, kind);
    return Promise.resolve();
  }
  publishing = publishing.then(async () => {
    const view = await buildView(runId);
    if (!view) return;
    if (published?.id === view.id && (published.state === "ended" || (kind === "updated" && view.revision <= published.revision))) return;
    send(view, kind);
  }).catch((error) => console.error(`[Experiments] Failed to publish run ${runId}:`, error));
  return publishing;
}

/** Sends changes made outside this service, such as the database moving a run to a new HEAD. */
export async function syncOpenRun(): Promise<void> {
  const open = await getOpenRun();
  if (open) {
    if (published?.id !== open.id || open.revision > published.revision) await publishExperimentRun(open.id, "updated");
    return;
  }
  if (!published || published.state === "ended") return;
  if (await getRun(published.id)) await publishExperimentRun(published.id, "updated");
  else send({ ...published, revision: published.revision + 1, state: "ended", pauseReason: null, endReason: "driver", endedAt: new Date().toISOString() }, "updated");
}

export function startExperimentRunSync(): () => void {
  const timer = setInterval(() => {
    void syncOpenRun().catch((error) => console.error("[Experiments] Run sync failed:", error));
  }, HEAD_SYNC_INTERVAL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

export async function getOpenRunView(): Promise<ExperimentRunView | null> {
  const open = await getOpenRun();
  return open ? buildView(open.id) : null;
}

const requireView = (runId: number) => io(async () => (await buildView(runId))!);

interface StartRunInput {
  versionId?: number;
  targetLaps?: number;
  allowUnknownSession?: boolean;
}

async function runOpenError(open: ExperimentRunRow): Promise<ExperimentRunError> {
  const owner = await getRunExperiment(open.experimentId);
  return new ExperimentRunError({ code: "run-open", run: { id: open.id, experimentId: open.experimentId, experimentName: owner?.name ?? "" } });
}

function namedIdentity({ gameId, carId, trackId, carName, trackName }: ExperimentRow): Pick<ExperimentRow, "carId" | "trackId"> {
  const game = tryGetServerGame(gameId);
  return {
    carId: carId || ((carName && game?.getCarIdByName?.(carName)) ?? null),
    trackId: trackId || ((trackName && game?.getTrackIdByName?.(trackName)) ?? null),
  };
}

const looseName = (name: string) => name.normalize("NFD").toLowerCase().replace(/[^a-z0-9]/g, "");

/** An older experiment can name a track that has several layouts, so only the names can be compared. */
function trackNameConflicts(experiment: ExperimentRow, identity: LiveSessionIdentity): boolean {
  if (experiment.trackId || !experiment.trackName || !identity.trackId) return false;
  const saved = looseName(experiment.trackName);
  const current = looseName(tryGetServerGame(identity.gameId)?.getTrackName(identity.trackId) ?? "");
  return !!saved && !!current && !current.includes(saved) && !saved.includes(current);
}

function startConflicts(experiment: ExperimentRow, identity: LiveSessionIdentity): boolean {
  return identityConflicts(experiment, identity) || trackNameConflicts(experiment, identity);
}

function startLayout(experiment: ExperimentRow): ExperimentRunError | { carId: string; trackId: string } {
  const known = { ...experiment, ...namedIdentity(experiment) };
  if (live && startConflicts(known, live)) return new ExperimentRunError({ code: "identity-mismatch" });
  const carId = known.carId || live?.carId;
  const trackId = known.trackId || live?.trackId;
  if (!carId) return new ExperimentRunError({ code: "car-required" });
  if (!trackId) return new ExperimentRunError({ code: "layout-required" });
  return { carId, trackId };
}

async function resolveStartLayout(experiment: ExperimentRow, allowUnknownSession: boolean | undefined): Promise<ExperimentRunError | { carId: string; trackId: string }> {
  const layout = startLayout(experiment);
  if (layout instanceof ExperimentRunError) return layout;
  const sessionType = live ? (await getRunSession(live.sessionId))?.sessionType : null;
  if (live && !allowUnknownSession && isUnknownSessionType(sessionType)) return new ExperimentRunError({ code: "session-type-unknown" });
  return layout;
}

async function startVersion(experimentId: number, versionId: number | null): Promise<ExperimentRunError | VersionRow | null> {
  if (versionId === null) return null;
  const version = await getRunVersion(versionId);
  return version?.experimentId === experimentId ? version : new ExperimentRunError({ code: "version-changed" });
}

async function defaultTargetLaps(gameId: string, version: VersionRow | null, layout: { carId: string; trackId: string }): Promise<number> {
  return suggestedTargetLaps(
    (version ? await bestLapSec(version.id) : null) ?? await getRecentLapTime({ gameId, ...layout }),
  );
}

async function insertRunFor(experiment: ExperimentRow, versionId: number | null, version: VersionRow | null, layout: { carId: string; trackId: string }, input: StartRunInput): Promise<number> {
  const targetLaps = input.targetLaps ?? await defaultTargetLaps(experiment.gameId, version, layout);
  return insertRun({
    experimentId: experiment.id,
    versionId,
    state: needsSetup(experiment.gameId, version) ? "waiting-setup" : "recording",
    targetLaps,
    allowUnknownSession: input.allowUnknownSession ?? false,
    startedAt: new Date().toISOString(),
  });
}

/** Call inside a serialized write. */
async function insertStartedRun(experimentId: number, input: StartRunInput): Promise<number | ExperimentRunError> {
  const experiment = await getRunExperiment(experimentId);
  if (!experiment) return new ExperimentRunError({ code: "experiment-not-found" });
  const open = await getOpenRun();
  if (open) return runOpenError(open);
  const versionId = input.versionId ?? experiment.headVersionId;
  const version = await startVersion(experimentId, versionId);
  if (version instanceof ExperimentRunError) return version;
  const layout = await resolveStartLayout(experiment, input.allowUnknownSession);
  if (layout instanceof ExperimentRunError) return layout;
  if (layout.carId !== experiment.carId || layout.trackId !== experiment.trackId) await setExperimentIdentity(experimentId, layout);
  return insertRunFor(experiment, versionId, version, layout, input);
}

export function startRun(experimentId: number, input: StartRunInput): Promise<ExperimentRunView> {
  return Effect.runPromise(Effect.gen(function* () {
    const started = yield* write<number | ExperimentRunError>(() => insertStartedRun(experimentId, input));
    if (typeof started !== "number") return yield* Effect.fail(started);
    yield* io(() => publishExperimentRun(started, "started"));
    return yield* requireView(started);
  }));
}

/** Runs one guarded change to a run, publishes it and returns the current view. */
function changeRun(runId: number, change: (run: ExperimentRunRow) => Promise<ExperimentRunError | ExperimentRunEventKind | null>): Promise<ExperimentRunView> {
  return Effect.runPromise(Effect.gen(function* () {
    const outcome = yield* write<ExperimentRunError | ExperimentRunEventKind | null>(async () => {
      const run = await getRun(runId);
      return run ? change(run) : new ExperimentRunError({ code: "run-not-found" });
    });
    if (outcome instanceof ExperimentRunError) return yield* Effect.fail(outcome);
    if (outcome) yield* io(() => publishExperimentRun(runId, outcome));
    return yield* requireView(runId);
  }));
}

export function confirmRunSetup(runId: number, versionId: number): Promise<ExperimentRunView> {
  return changeRun(runId, async (run) => {
    if (run.state === "ended") return new ExperimentRunError({ code: "run-ended" });
    if (run.versionId !== versionId) return new ExperimentRunError({ code: "version-changed" });
    if (run.setupConfirmedAt) return null;
    await updateRun(run.id, { setupConfirmedAt: new Date().toISOString(), ...(run.state === "waiting-setup" ? { state: "recording" } : {}) });
    return "updated";
  });
}

async function resumePaused(run: ExperimentRunRow, experiment: ExperimentRow): Promise<void> {
  const version = run.versionId === null ? null : await getRunVersion(run.versionId);
  await updateRun(run.id, { state: activeState(run, experiment.gameId, version), pauseReason: null });
}

export function resumeRun(runId: number): Promise<ExperimentRunView> {
  return changeRun(runId, async (run) => {
    if (run.state === "ended") return new ExperimentRunError({ code: "run-ended" });
    if (run.state !== "paused") return null;
    const experiment = (await getRunExperiment(run.experimentId))!;
    if (live && identityConflicts(experiment, live)) return new ExperimentRunError({ code: "identity-mismatch" });
    await resumePaused(run, experiment);
    return "updated";
  });
}

async function endOpenRun(run: ExperimentRunRow, endReason: RunEndReason): Promise<void> {
  await updateRun(run.id, { ...await verdictPatch(run), state: "ended", endReason, pauseReason: null, endedAt: new Date().toISOString() });
}

export function endRun(runId: number): Promise<ExperimentRunView> {
  return changeRun(runId, async (run) => {
    if (run.state === "ended") return null;
    await endOpenRun(run, "driver");
    return "updated";
  });
}

export function assignRunLaps(runId: number, versionId: number, lapIds: number[]): Promise<ExperimentRunView> {
  return changeRun(runId, async (run) => {
    const unassigned = new Set((await getLapsInRun(run.id)).filter((lap) => lap.experimentVersionId === null).map((lap) => lap.id));
    if (run.versionId === null || lapIds.some((id) => !unassigned.has(id))) return new ExperimentRunError({ code: "lap-not-unassigned" });
    const version = await getRunVersion(run.versionId);
    const experiment = (await getRunExperiment(run.experimentId))!;
    if (run.versionId !== versionId || activeState(run, experiment.gameId, version) === "waiting-setup") {
      return new ExperimentRunError({ code: "version-changed" });
    }
    const before = await countCleanLaps(run);
    await assignUnassignedLaps(run.id, versionId, lapIds);
    const after = await countCleanLaps(run);
    const reached = after >= run.targetLaps;
    await updateRun(run.id, reached ? await verdictPatch(run) : {});
    if (run.state === "ended") return null;
    return reached && before < run.targetLaps ? "target-reached" : "updated";
  });
}

async function lapProgress(run: ExperimentRunRow, counted: boolean): Promise<{ cleanLaps: number; reached: boolean }> {
  if (!counted) return { cleanLaps: 0, reached: false };
  const cleanLaps = await countCleanLaps(run);
  return { cleanLaps, reached: cleanLaps >= run.targetLaps };
}

function lapEventKind(reason: string | null, counted: boolean, onTarget: boolean): ExperimentRunEventKind {
  if (reason) return "lap-rejected";
  if (!counted) return "updated";
  return onTarget ? "target-reached" : "lap-counted";
}

export interface LapRunLink {
  fields: { experimentId: number; experimentVersionId: number | null; experimentRunId: number; experimentOuting: number } | null;
  /** Call inside the same write as the lap insert. Resolves to the publication to await after the write. */
  record: (lapId: number) => Promise<() => Promise<void>>;
}

/** The trip a lap that just ended was driven in. Read it before waiting for the database: the car may leave the pits meanwhile. */
export function liveTripOf(sessionId: number): Trip | undefined {
  return liveTrips.get(sessionId);
}

function outingOf(trip: Trip, run: ExperimentRunRow): number {
  return trip.ended?.runId === run.id ? trip.ended.outing : run.outing;
}

/** Decides which open run a new lap belongs to. Call inside the write that inserts the lap. */
export async function linkLapToRun(sessionId: number, trip: Trip | undefined, lap: RunLapFacts): Promise<LapRunLink | null> {
  if (!trip) return null;
  const run = await getOpenRun();
  if (!run || run.state === "paused") return null;
  const experiment = await getRunExperiment(run.experimentId);
  const session = await getRunSession(sessionId);
  if (!experiment || !session || !identityMatches(experiment, session)) return null;

  const allowed = isSessionTypeAllowed(session.sessionType, run.allowUnknownSession);
  const confirmed = run.state === "recording";
  const reason = lapRejectReason(lap) ?? (allowed ? null : "session-type");
  const counted = confirmed && reason === null;
  const experimentOuting = outingOf(trip, run);
  // The car left the pits before this lap was saved, so the exit found nothing to count yet.
  const lateForExit = allowed && trip !== currentTrip && trip.ended?.runId === run.id && experimentOuting === run.outing;
  return {
    fields: allowed ? { experimentId: run.experimentId, experimentVersionId: confirmed ? run.versionId : null, experimentRunId: run.id, experimentOuting } : null,
    record: async (lapId) => {
      const { cleanLaps, reached } = await lapProgress(run, counted);
      await updateRun(run.id, { lastLapId: lapId, lastLapReason: reason, ...(lateForExit ? { outing: run.outing + 1 } : {}), ...(reached ? await verdictPatch(run) : {}) });
      const kind = lapEventKind(reason, counted, cleanLaps === run.targetLaps);
      return () => publishExperimentRun(run.id, kind);
    },
  };
}

/** Call inside a serialized write, when a trip is over and the next one starts. */
async function startNextOuting(run: ExperimentRunRow, ended: Trip): Promise<boolean> {
  ended.ended ??= { runId: run.id, outing: run.outing };
  if (!await hasLapInOuting(run.id, run.outing)) return false;
  await updateRun(run.id, { outing: run.outing + 1 });
  return true;
}

async function followIdentity(run: ExperimentRunRow, experiment: ExperimentRow, identity: LiveSessionIdentity): Promise<boolean> {
  if (run.state !== "paused") return false;
  if (identityMatches(experiment, identity)) await resumePaused(run, experiment);
  else if (run.pauseReason === "restarted") await updateRun(run.id, { pauseReason: "identity-unknown" });
  else return false;
  return true;
}

/** `endedTrip` is the trip of the session this one replaced. */
async function reconcile(identity: LiveSessionIdentity, endedTrip: Trip | undefined): Promise<void> {
  const changed = await withDatabaseWrite(async () => {
    const run = await getOpenRun();
    if (!run) return null;
    const experiment = await getRunExperiment(run.experimentId);
    if (!experiment) return null;
    if (identityConflicts(experiment, identity)) {
      await endOpenRun(run, "identity-changed");
      return run.id;
    }
    const nextOuting = !!endedTrip && await startNextOuting(run, endedTrip);
    const resumed = await followIdentity(run, experiment, identity);
    return nextOuting || resumed ? run.id : null;
  }, undefined, "experiment.run");
  if (changed !== null) await publishExperimentRun(changed, "updated");
}

/** Call inside a serialized write. */
async function applyPitMove(run: ExperimentRunRow, trip: Trip, move: PitMove): Promise<void> {
  if (move === "left") {
    // A run that started in the pits has no trip behind it yet.
    if (trip.ended?.runId === run.id && await startNextOuting(run, trip)) return;
  } else if (move === "entered" || (inPits && await hasLapInOuting(run.id, run.outing))) {
    trip.ended ??= { runId: run.id, outing: run.outing };
  }
  await updateRun(run.id, {});
}

function beginTrip(sessionId: number, trip: Trip): void {
  liveTrips.set(sessionId, trip);
  currentTrip = trip;
}

async function movePits(sessionId: number, move: PitMove): Promise<void> {
  const changed = await withDatabaseWrite(async () => {
    const run = await getOpenRun();
    if (run) await applyPitMove(run, liveTrips.get(sessionId)!, move);
    if (move === "left") beginTrip(sessionId, { ended: null });
    return run?.id ?? null;
  }, undefined, "experiment.run");
  if (changed !== null) await publishExperimentRun(changed, "updated");
}

function observeDrive(sessionId: number, packet: TelemetryPacket): Promise<void> | undefined {
  drive ??= { sessionId, sessionUID: undefined, lapNumber: 0, lapClockSec: 0 };
  drive.sessionId = sessionId;
  drive.sessionUID = packet.sessionUID;
  drive.lapNumber = packet.LapNumber;
  drive.lapClockSec = packet.CurrentLap;
  const move = pitSignal.observe(packet);
  if (!move) return undefined;
  reportInPits(pitSignal.inPits);
  return movePits(sessionId, move).catch((error) => console.error("[Experiments] Failed to follow the pits:", error));
}

/** Gives a new session its trip. Returns the trip it ends, or undefined when the drive goes on. */
function openSession(sessionId: number, packet: TelemetryPacket): Trip | undefined {
  const previous = drive ? liveTrips.get(drive.sessionId) : undefined;
  if (!drive || drive.sessionId === sessionId || continuesDrive(drive, packet)) {
    if (!liveTrips.has(sessionId)) beginTrip(sessionId, previous ?? { ended: null });
    return undefined;
  }
  beginTrip(sessionId, { ended: null });
  pitSignal = new PitSignal();
  reportInPits(null);
  return previous;
}

/**
 * Feed the live session on every packet. Cheap until the session, its identity or the pits change,
 * which ends, resumes or leaves the open run, or starts its next outing.
 */
export function observeLiveSession(session: LiveSessionIdentity, packet: TelemetryPacket): Promise<void> | undefined {
  if (live && live.sessionId === session.sessionId && live.carId === session.carId && live.trackId === session.trackId) {
    return observeDrive(session.sessionId, packet);
  }
  const identity = { sessionId: session.sessionId, gameId: session.gameId, carId: session.carId, trackId: session.trackId };
  followSession(identity);
  const endedTrip = openSession(identity.sessionId, packet);
  return reconcile(identity, endedTrip).then(() => observeDrive(identity.sessionId, packet), (error) => {
    followSession(null);
    console.error("[Experiments] Failed to follow the live session:", error);
  });
}

async function pauseOpenRun(pauseReason: "game-disconnected" | "restarted", leavesPitsUnknown = false): Promise<void> {
  const changed = await withDatabaseWrite(async () => {
    const run = await getOpenRun();
    if (!run) return null;
    if (run.state === "paused" && (pauseReason !== "restarted" || run.pauseReason === pauseReason)) {
      if (!leavesPitsUnknown) return null;
      await updateRun(run.id, {});
      return run.id;
    }
    await updateRun(run.id, { state: "paused", pauseReason });
    return run.id;
  }, undefined, "experiment.run");
  if (changed !== null) await publishExperimentRun(changed, "updated");
}

export function liveGameLost(): Promise<void> {
  const leavesPitsUnknown = live !== null && inPits !== null;
  followSession(null);
  return pauseOpenRun("game-disconnected", leavesPitsUnknown);
}

/** Call when the thread reading the game exits; it can no longer report the game as lost. */
export async function liveSourceStopped(): Promise<void> {
  if (live) await liveGameLost();
  inPits = null;
}

export function pauseOpenRunOnStartup(): Promise<void> {
  live = null;
  liveTrips.clear();
  currentTrip = null;
  drive = null;
  pitSignal = new PitSignal();
  inPits = null;
  return pauseOpenRun("restarted");
}
