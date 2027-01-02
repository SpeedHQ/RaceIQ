import { Effect } from "effect";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { RequestContext } from "@mastra/core/request-context";
import { getLatestChatTurnText } from "@raceiq/assistant/ai/chat-message-context";
import { isCoachingPaceLap } from "@raceiq/shared/racing/lap-classification";
import type { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { cacheGet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { setCornerCoachingReader } from "@raceiq/assistant/mastra/tools/corner-coaching";
import { resolveScopedLap } from "@raceiq/assistant/mastra/tools/lap-scope";
import { runCachedLapJob } from "../worker-pool/result-cache";
import { cornerCoaching, type CornerCoachingAnalysis, type CornerCoachingInput } from "./corner-coaching-job";

type Recorded = NonNullable<Awaited<ReturnType<typeof getLapById>>>;
type Scope = { lap: Recorded; sessionLaps: readonly LapMeta[] } | { branchLaps: readonly LapMeta[] };

/** Telemetry cached on this thread counts as available: a worker cannot see this cache. */
export function cornerCoachingInput(targetId: number, laps: readonly LapMeta[]): CornerCoachingInput {
  const roster = laps.filter(isCoachingPaceLap).map((lap) =>
    lap.telemetryAvailable || lap.standaloneCaptureReady || !cacheGet(lap.id)?.length ? lap : { ...lap, telemetryAvailable: true });
  return { targetId, roster };
}

function runCornerCoaching(input: CornerCoachingInput): Promise<CornerCoachingAnalysis> {
  return runCachedLapJob(cornerCoaching, input, { lapIds: [input.targetId, ...input.roster.map((lap) => lap.id)], keep: (analysis) => analysis.available && analysis.allDecoded });
}

export function bindCornerCoaching(context: RequestContext, scope: Scope) {
  const roster = "branchLaps" in scope ? scope.branchLaps : scope.sessionLaps;
  // The live engineer's roster is numbered as the game counts, while the worker reads the saved numbers.
  const lapNumberOf = (lapId: number, saved: number) => roster.find(({ id }) => id === lapId)?.lapNumber ?? saved;
  const evidence = new Map<number, Promise<CornerCoachingAnalysis>>();
  function readTarget(id: number): Promise<CornerCoachingAnalysis> {
    return Effect.runPromise(Effect.tryPromise({
      try: () => runCornerCoaching(cornerCoachingInput(id, roster)),
      catch: (cause) => cause,
    }).pipe(Effect.tapError(() => Effect.sync(() => evidence.delete(id)))));
  }
  setCornerCoachingReader(context, async (id, kind) => {
    const request = getLatestChatTurnText(context);
    const requestedNumbers = [...new Set(Array.from(request.matchAll(/\blap\s*#?\s*(\d+)\b/gi), match => Number(match[1])))];
    // The tool resolves an omitted lapId to the only scoped lap; with several scoped laps the model chose this one explicitly.
    const lapIdMayBeOmitted = (() => { try { return resolveScopedLap(context) === id; } catch { return false; } })();
    if ("branchLaps" in scope && requestedNumbers.length === 1 && lapIdMayBeOmitted) {
      const matches = scope.branchLaps.filter(lap => lap.lapNumber === requestedNumbers[0]);
      if (matches.length !== 1) return { available: false, reason: "Requested lap number unavailable or ambiguous in this branch. Ask which recording." };
      id = matches[0].id;
    }
    if (!("lap" in scope && scope.lap.id === id) && !roster.some(lap => lap.id === id)) throw Error("Target lap outside coaching scope.");
    let read = evidence.get(id);
    if (!read) evidence.set(id, read = readTarget(id));
    const result = await read;
    if (!result.available) return result;
    const { coasts } = result;
    const targetLap = lapNumberOf(id, result.targetLap);
    const corners = result.references[kind].map(({ reference: saved, start, ...segment }) => {
      const reference = saved && { ...saved, lapNumber: lapNumberOf(saved.lapId, saved.lapNumber) };
      const cue = reference?.cue;
      const direction = cue && (kind === "brake" ? cue.changeM > 0 ? "later" : "earlier" : cue.changeM > 0 ? "wider" : "tighter");
      const coast = kind === "brake" && coasts.has(start);
      return {
        evidenceId: `corner:${id}:${start}:${kind}:${reference?.lapId ?? "solo"}`,
        actionId: direction ? `${kind}.${direction}` : null,
        ...segment, referenceLap: reference?.lapNumber ?? null, referenceSeconds: reference?.seconds ?? null, referenceExitKmh: reference?.exitKmh ?? null,
        segmentTiming: reference ? `#${targetLap}: ${segment.targetSeconds} s; #${reference.lapNumber}: ${reference.seconds} s; Δ ${segment.quickerBySeconds} s` : null,
        ...(coast ? { detector: "coast-after-brake-release-then-throttle-while-turning", quickerCornerReferenceSupportsMarker: Boolean(cue) } : {}),
        instruction: cue && reference ? { targetLap, referenceLap: reference.lapNumber, measurement: cue.kind === "brake" ? "first-brake-application" : "driven-line-offset", directionToTryOnTarget: direction, metres: Math.abs(cue.changeM), phase: cue.phase, targetLapDistanceM: cue.atM, ...(cue.kind === "brake" ? { testBrakeOnDistanceM: cue.atM + cue.changeM } : {}) } : null,
        experiment: cue ? "test-measured-instruction" : kind === "line" ? "repeat-current-line-unchanged" : "repeat-current-brake-marker-unchanged",
        nextLapCheck: coast ? ["coast-duration", "exit-speed"] : kind === "brake" ? ["brake-on-distance"] : cue ? ["path-at-same-phase"] : ["segment-time-repeatability"],
      };
    });
    const named = corners.filter(c => new RegExp(`(?<![\\p{L}\\p{N}])${c.name.replace(/\s*\(\d+\)$/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu").test(request));
    return { available: true, targetLap, kind, corners: named.length ? named : corners };
  });
}
