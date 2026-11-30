import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { RequestContext } from "@mastra/core/request-context";
import { getLatestChatTurnText } from "@raceiq/assistant/ai/chat-message-context";
import { isPaceLap } from "@raceiq/shared/racing/lap-classification";
import { segmentPromptNames } from "@raceiq/shared/racing/tracks/segment-label";
import { getLapById, getSessionLaps } from "@raceiq/backend-core/db/lap-read-queries";
import { cacheGet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { computeLapSegmentStats, steerScaleFor } from "@raceiq/backend-core/lap-analysis/metrics";
import { coastAfterBrakeCorners, compareEvidence, cornerPassage } from "@raceiq/assistant/ai/compare-evidence";
import { setCornerCoachingReader } from "@raceiq/assistant/mastra/tools/corner-coaching";
import { resolveLapSegments } from "../tracks/corner-resolution";

type Recorded = NonNullable<Awaited<ReturnType<typeof getLapById>>>;
type Scope = { lap: Recorded } | { branchLaps: readonly LapMeta[] };

type MeasuredCue = NonNullable<ReturnType<typeof compareEvidence>["rows"][number]["cue"]>;
type Passage = { lapId: number; lapNumber: number; seconds: number; exitKmh: number | null; cue: MeasuredCue | null };

export async function sessionCornerReferences(target: Recorded, roster: readonly LapMeta[], segments: Awaited<ReturnType<typeof resolveLapSegments>>, kind?: MeasuredCue["kind"]) {
  const gameId = target.gameId;
  const names = segmentPromptNames(segments);
  const scope = roster.filter(l => l.sessionId === target.sessionId && l.gameId === gameId && l.trackId === target.trackId && l.carId === target.carId);
  const eligible = (l: Pick<LapMeta, "isValid" | "classification" | "experimentExcluded" | "lapTime">) => l.isValid && isPaceLap(l.classification) && !l.experimentExcluded && l.lapTime > 0;
  function passages(lap: Recorded) {
    const stats = computeLapSegmentStats(lap.telemetry, segments, steerScaleFor(gameId));
    return new Map(stats.filter(s => s.type === "corner").map(s => {
      const passage = cornerPassage(lap.telemetry, s);
      const seconds = Number.isFinite(s.timeSec) && s.timeSec > 0 ? +s.timeSec.toFixed(3) : passage?.seconds ?? null;
      return [s.startFrac, { seconds, exitKmh: passage?.exitKmh ?? null, clock: s.timeSec > 0 ? "segment" : "lap" }] as const;
    }));
  }
  const base = passages(target);
  const corners = segments.flatMap((s,i) => s.type === "corner" ? [{ name: names[i], start: s.startFrac, target: base.get(s.startFrac), timed: 0, ties: 0, quicker: [] as Passage[] }] : []);
  const selected = scope.find(l => l.id === target.id);
  let candidates = 0;
  if (gameId && target.carId && target.trackId && selected && eligible(selected)) {
    for (const meta of scope) {
      if (meta.id === target.id || !eligible(meta)) continue;
      candidates++;
      if (!(meta.telemetryAvailable || meta.standaloneCaptureReady || cacheGet(meta.id)?.length)) continue;
      const lap = await getLapById(meta.id);
      if (!lap || lap.telemetry.length < 2) continue;
      const other = passages(lap);
      const faster = corners.filter(c => {
        const p = other.get(c.start);
        if (!p?.seconds || !c.target?.seconds || p.clock !== c.target.clock) return false;
        c.timed++;
        if (p.seconds === c.target.seconds) c.ties++;
        return p.seconds < c.target.seconds;
      });
      if (!faster.length) continue;
      const positions = meta.source !== "motec" && selected.source !== "motec";
      const rows = kind === "line" && !positions ? [] : compareEvidence({ ...target, gameId }, { ...lap, gameId }, segments, false, { target: "A", kind: positions ? kind : "brake" }).rows;
      const cues = new Map(rows.map(row => [row.name, row.cue]));
      for (const c of faster) {
        const p = other.get(c.start)!;
        c.quicker.push({ lapId: lap.id, lapNumber: lap.lapNumber, seconds: p.seconds!, exitKmh: p.exitKmh, cue: cues.get(c.name) ?? null });
      }
    }
  }
  return corners.map(c => {
    const best = c.quicker.reduce<Passage | null>((b,p) => !b || p.seconds < b.seconds || (p.seconds === b.seconds && p.lapId < b.lapId) ? p : b, null);
    const cue = best?.cue;
    const targetRank = !c.timed ? "unranked" : best ? "slower" : c.ties ? "joint-fastest" : "fastest";
    return { name: c.name, start: c.start, targetRank, status: best ? "quicker" : !c.target?.seconds ? "timing-unavailable" : !candidates ? "no-comparable-lap" : c.timed ? "no-quicker-corner" : "timing-unavailable", targetSeconds: c.target?.seconds ?? null, targetExitKmh: c.target?.exitKmh ?? null, reference: best, quickerBySeconds: best ? +(c.target!.seconds! - best.seconds).toFixed(3) : null, timedLaps: c.timed, quickerLaps: c.quicker.length, samePatternLaps: cue ? c.quicker.filter(p => p.cue?.kind === cue.kind && p.cue.phase === cue.phase && Math.sign(p.cue.changeM) === Math.sign(cue.changeM)).length : null };
  });
}

export function bindCornerCoaching(context: RequestContext, scope: Scope) {
  setCornerCoachingReader(context, async (id, kind) => {
    const request = getLatestChatTurnText(context);
    const requestedNumbers = [...new Set(Array.from(request.matchAll(/\blap\s*#?\s*(\d+)\b/gi), match => Number(match[1])))];
    if ("branchLaps" in scope && requestedNumbers.length === 1) {
      const matches = scope.branchLaps.filter(lap => lap.lapNumber === requestedNumbers[0]);
      if (matches.length !== 1) return { available: false, reason: "Requested lap number unavailable or ambiguous in this branch. Ask which recording." };
      id = matches[0].id;
    }
    const selected = "lap" in scope ? scope.lap : scope.branchLaps.find(lap => lap.id === id);
    if (!selected || selected.id !== id) throw Error("Target lap outside coaching scope.");
    const target = "lap" in scope ? scope.lap : await getLapById(id);
    if (!target?.gameId || target.telemetry.length < 2) return { available: false, reason: "Target telemetry unavailable." };
    const gameId = target.gameId;
    const segments = await resolveLapSegments(target.trackId, gameId);
    if (!segments.length) return { available: false, reason: "No measured corner boundaries." };
    const laps = "branchLaps" in scope ? scope.branchLaps : await getSessionLaps(gameId, target.sessionId);
    const references = await sessionCornerReferences(target, laps, segments, kind);
    const coasts = kind === "brake" ? coastAfterBrakeCorners({ gameId, telemetry: target.telemetry }, segments) : null;
    const corners = references.map(({ reference, start, ...segment }) => {
      const cue = reference?.cue;
      const direction = cue && (kind === "brake" ? cue.changeM > 0 ? "later" : "earlier" : cue.changeM > 0 ? "wider" : "tighter");
      const coast = coasts?.has(start);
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
    const named = corners.filter(c => request.toLowerCase().includes(c.name.replace(/\s*\(\d+\)$/, "").toLowerCase()));
    return { available: true, targetLap: target.lapNumber, kind, corners: named.length ? named : corners };
  });
}
