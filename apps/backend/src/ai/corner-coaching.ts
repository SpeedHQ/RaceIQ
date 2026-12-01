import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { RequestContext } from "@mastra/core/request-context";
import { getLatestChatTurnText } from "@raceiq/assistant/ai/chat-message-context";
import { isCoachingPaceLap } from "@raceiq/shared/racing/lap-classification";
import { segmentPromptNames } from "@raceiq/shared/racing/tracks/segment-label";
import { getLapById, getSessionLaps } from "@raceiq/backend-core/db/lap-read-queries";
import { cacheGet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { coachingTrace, segmentPassage } from "@raceiq/assistant/ai/coaching-trace";
import { coastAfterBrakeCorners, compareEvidence } from "@raceiq/assistant/ai/compare-evidence";
import { setCornerCoachingReader } from "@raceiq/assistant/mastra/tools/corner-coaching";
import type { CornerCue } from "@raceiq/assistant/ai/compare-corner-cues";
import { resolveScopedLap } from "@raceiq/assistant/mastra/tools/lap-scope";
import { resolveLapSegments } from "../tracks/corner-resolution";

type Recorded = NonNullable<Awaited<ReturnType<typeof getLapById>>>;
type Scope = { lap: Recorded } | { branchLaps: readonly LapMeta[] };

type Kind = CornerCue["kind"];
type Passage = { lapId: number; lapNumber: number; seconds: number; exitKmh: number | null; cues: Record<Kind, CornerCue | null> | null };
export type CornerReference = {
  name: string; start: number; targetRank: "unranked" | "slower" | "joint-fastest" | "fastest"; practiceComparison: boolean;
  status: "quicker" | "timing-unavailable" | "no-comparable-lap" | "no-quicker-corner"; targetSeconds: number | null; targetExitKmh: number | null;
  reference: { lapId: number; lapNumber: number; seconds: number; exitKmh: number | null; cue: CornerCue | null } | null;
  quickerBySeconds: number | null; timedLaps: number; quickerLaps: number; samePatternLaps: number | null;
};

export async function sessionCornerReferences(target: Recorded, roster: readonly LapMeta[], segments: Awaited<ReturnType<typeof resolveLapSegments>>, coasts: ReadonlySet<number>): Promise<(kind: Kind) => CornerReference[]> {
  const gameId = target.gameId;
  const names = segmentPromptNames(segments);
  const scope = roster.filter(l => l.sessionId === target.sessionId && l.gameId === gameId && l.trackId === target.trackId && l.carId === target.carId);
  function passages(lap: Recorded) {
    const trace = coachingTrace(lap.telemetry, lap.lapTime);
    return new Map(segments.filter(s => s.type === "corner").map(s => [s.startFrac, segmentPassage(trace, s.startFrac, s.endFrac)]));
  }
  const base = passages(target);
  const corners = segments.flatMap((s,i) => s.type === "corner" ? [{ name: names[i], start: s.startFrac, target: base.get(s.startFrac), timed: 0, validReference: false, ties: 0, quicker: [] as Passage[] }] : []);
  const selected = scope.find(l => l.id === target.id);
  let candidates = 0;
  if (gameId && target.carId && target.trackId && selected && isCoachingPaceLap(selected)) {
    const references = scope.filter(meta => meta.id !== target.id && isCoachingPaceLap(meta));
    references.sort((a, b) => Number(b.isValid) - Number(a.isValid));
    for (const meta of references) {
      if (!meta.isValid && corners.every(c => c.validReference)) break;
      candidates++;
      if (!(meta.telemetryAvailable || meta.standaloneCaptureReady || cacheGet(meta.id)?.length)) continue;
      const lap = await getLapById(meta.id);
      if (!lap || lap.telemetry.length < 2) continue;
      const other = passages(lap);
      const timed = corners.filter(c => {
        const p = other.get(c.start);
        if (!meta.isValid && c.validReference) return false;
        return Boolean(p?.seconds && c.target?.seconds);
      });
      const faster = timed.filter(c => other.get(c.start)!.seconds! < c.target!.seconds!);
      let cues = new Map<string, Passage["cues"]>();
      if (faster.length) {
        try {
          cues = new Map(compareEvidence({ ...target, gameId }, { ...lap, gameId }, segments, false, { target: "A", coastCorners: coasts }).rows.map(row => [row.name, row.cues ?? null]));
        } catch {
          continue;
        }
      }
      for (const c of timed) {
        c.timed++;
        c.validReference = meta.isValid;
        if (other.get(c.start)!.seconds === c.target!.seconds) c.ties++;
      }
      for (const c of faster) {
        const p = other.get(c.start)!;
        c.quicker.push({ lapId: lap.id, lapNumber: lap.lapNumber, seconds: p.seconds!, exitKmh: p.exitKmh, cues: cues.get(c.name) ?? null });
      }
    }
  }
  return (kind: Kind) => corners.map(c => {
    const best = c.quicker.reduce<Passage | null>((b,p) => !b || p.seconds < b.seconds || (p.seconds === b.seconds && p.lapId < b.lapId) ? p : b, null);
    const cue = best?.cues?.[kind] ?? null;
    const targetRank = !c.timed ? "unranked" : best ? "slower" : c.ties ? "joint-fastest" : "fastest";
    const reference = best && { lapId: best.lapId, lapNumber: best.lapNumber, seconds: best.seconds, exitKmh: best.exitKmh, cue };
    return { name: c.name, start: c.start, targetRank, practiceComparison: c.timed > 0 && (!target.isValid || !c.validReference), status: best ? "quicker" : !c.target?.seconds ? "timing-unavailable" : !candidates ? "no-comparable-lap" : c.timed ? "no-quicker-corner" : "timing-unavailable", targetSeconds: c.target?.seconds ?? null, targetExitKmh: c.target?.exitKmh ?? null, reference, quickerBySeconds: best ? +(c.target!.seconds! - best.seconds).toFixed(3) : null, timedLaps: c.timed, quickerLaps: c.quicker.length, samePatternLaps: cue ? c.quicker.filter(p => { const other = p.cues?.[kind]; return other?.phase === cue.phase && Math.sign(other.changeM) === Math.sign(cue.changeM); }).length : null };
  });
}

export function bindCornerCoaching(context: RequestContext, scope: Scope) {
  const evidence = new Map<number, ReturnType<typeof readTarget>>();
  async function readTarget(id: number) {
    const target = "lap" in scope ? scope.lap : await getLapById(id);
    if (!target?.gameId || target.telemetry.length < 2) return { available: false as const, reason: "Target telemetry unavailable." };
    const gameId = target.gameId;
    const segments = await resolveLapSegments(target.trackId, gameId);
    if (!segments.length) return { available: false as const, reason: "No measured corner boundaries." };
    const laps = "branchLaps" in scope ? scope.branchLaps : await getSessionLaps(gameId, target.sessionId);
    const coasts = coastAfterBrakeCorners({ gameId, telemetry: target.telemetry }, segments);
    return { available: true as const, target, coasts, references: await sessionCornerReferences(target, laps, segments, coasts) };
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
    const selected = "lap" in scope ? scope.lap : scope.branchLaps.find(lap => lap.id === id);
    if (!selected || selected.id !== id) throw Error("Target lap outside coaching scope.");
    let read = evidence.get(id);
    if (!read) evidence.set(id, read = readTarget(id));
    const result = await read;
    if (!result.available) return result;
    const { target, coasts } = result;
    const corners = result.references(kind).map(({ reference, start, ...segment }) => {
      const cue = reference?.cue;
      const direction = cue && (kind === "brake" ? cue.changeM > 0 ? "later" : "earlier" : cue.changeM > 0 ? "wider" : "tighter");
      const coast = kind === "brake" && coasts.has(start);
      return {
        evidenceId: `corner:${id}:${start}:${kind}:${reference?.lapId ?? "solo"}`,
        actionId: direction ? `${kind}.${direction}` : null,
        ...segment, referenceLap: reference?.lapNumber ?? null, referenceSeconds: reference?.seconds ?? null, referenceExitKmh: reference?.exitKmh ?? null,
        segmentTiming: reference ? `#${target.lapNumber}: ${segment.targetSeconds} s; #${reference.lapNumber}: ${reference.seconds} s; Δ ${segment.quickerBySeconds} s` : null,
        ...(coast ? { detector: "coast-after-brake-release-then-throttle-while-turning", quickerCornerReferenceSupportsMarker: Boolean(cue) } : {}),
        instruction: cue && reference ? { targetLap: target.lapNumber, referenceLap: reference.lapNumber, measurement: cue.kind === "brake" ? "first-brake-application" : "driven-line-offset", directionToTryOnTarget: direction, metres: Math.abs(cue.changeM), phase: cue.phase, targetLapDistanceM: cue.atM, ...(cue.kind === "brake" ? { testBrakeOnDistanceM: cue.atM + cue.changeM } : {}) } : null,
        experiment: cue ? "test-measured-instruction" : kind === "line" ? "repeat-current-line-unchanged" : "repeat-current-brake-marker-unchanged",
        nextLapCheck: coast ? ["coast-duration", "exit-speed"] : kind === "brake" ? ["brake-on-distance"] : cue ? ["path-at-same-phase"] : ["segment-time-repeatability"],
      };
    });
    const named = corners.filter(c => new RegExp(`(?<![\\p{L}\\p{N}])${c.name.replace(/\s*\(\d+\)$/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu").test(request));
    return { available: true, targetLap: target.lapNumber, kind, corners: named.length ? named : corners };
  });
}
