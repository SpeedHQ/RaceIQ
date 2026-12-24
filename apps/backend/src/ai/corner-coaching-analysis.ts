import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { segmentPromptNames } from "@raceiq/shared/racing/tracks/segment-label";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { cacheDelete, cacheGet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { coachingTrace, segmentPassage } from "@raceiq/assistant/ai/coaching-trace";
import { coastAfterBrakeCorners, compareEvidence } from "@raceiq/assistant/ai/compare-evidence";
import type { CornerCue } from "@raceiq/assistant/ai/compare-corner-cues";
import type { WorkerJob } from "@raceiq/worker-pool/job";
import { resolveLapSegments } from "../tracks/corner-resolution";
import { cornerCoaching, type CornerCoachingAnalysis, type CornerCoachingInput, type CornerCueKind, type CornerReference } from "./corner-coaching-job";

type LapLoader = (id: number) => ReturnType<typeof getLapById>;
type Recorded = NonNullable<Awaited<ReturnType<LapLoader>>>;
type Passage = { lapId: number; lapNumber: number; seconds: number; exitKmh: number | null; cues: Record<CornerCueKind, CornerCue | null> | null };

async function sessionCornerReferences(target: Recorded, roster: readonly LapMeta[], segments: Awaited<ReturnType<typeof resolveLapSegments>>, coasts: ReadonlySet<number>, loadLap: LapLoader): Promise<(kind: CornerCueKind) => CornerReference[]> {
  const gameId = target.gameId;
  const names = segmentPromptNames(segments);
  const scope = roster.filter(l => l.sessionId === target.sessionId && l.gameId === gameId && l.trackId === target.trackId && l.carId === target.carId);
  function passages(lap: Recorded) {
    const trace = coachingTrace(lap.telemetry, lap.lapTime);
    return new Map(segments.filter(s => s.type === "corner").map(s => [s.startFrac, segmentPassage(trace, s.startFrac, s.endFrac)]));
  }
  const base = passages(target);
  const corners = segments.flatMap((s,i) => s.type === "corner" ? [{ name: names[i], start: s.startFrac, target: base.get(s.startFrac), timed: 0, validReference: false, ties: 0, quicker: [] as Passage[] }] : []);
  let candidates = 0;
  if (gameId && target.carId && target.trackId && scope.some(l => l.id === target.id)) {
    const references = scope.filter(meta => meta.id !== target.id);
    references.sort((a, b) => Number(b.isValid) - Number(a.isValid));
    for (const meta of references) {
      if (!meta.isValid && corners.every(c => c.validReference)) break;
      candidates++;
      if (!(meta.telemetryAvailable || meta.standaloneCaptureReady)) continue;
      const lap = await loadLap(meta.id);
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
  return (kind: CornerCueKind) => corners.map(c => {
    const best = c.quicker.reduce<Passage | null>((b,p) => !b || p.seconds < b.seconds || (p.seconds === b.seconds && p.lapId < b.lapId) ? p : b, null);
    const cue = best?.cues?.[kind] ?? null;
    const targetRank = !c.timed ? "unranked" : best ? "slower" : c.ties ? "joint-fastest" : "fastest";
    const reference = best && { lapId: best.lapId, lapNumber: best.lapNumber, seconds: best.seconds, exitKmh: best.exitKmh, cue };
    return { name: c.name, start: c.start, targetRank, practiceComparison: c.timed > 0 && (!target.isValid || !c.validReference), status: best ? "quicker" : !c.target?.seconds ? "timing-unavailable" : !candidates ? "no-comparable-lap" : c.timed ? "no-quicker-corner" : "timing-unavailable", targetSeconds: c.target?.seconds ?? null, targetExitKmh: c.target?.exitKmh ?? null, reference, quickerBySeconds: best ? +(c.target!.seconds! - best.seconds).toFixed(3) : null, timedLaps: c.timed, quickerLaps: c.quicker.length, samePatternLaps: cue ? c.quicker.filter(p => { const other = p.cues?.[kind]; return other?.phase === cue.phase && Math.sign(other.changeM) === Math.sign(cue.changeM); }).length : null };
  });
}

export async function analyzeCornerCoaching({ targetId, roster }: CornerCoachingInput, readLap: LapLoader = getLapById): Promise<CornerCoachingAnalysis> {
  let allDecoded = true;
  const loadLap: LapLoader = async (id) => {
    const lap = await readLap(id);
    if (!lap || lap.parseError) allDecoded = false;
    return lap;
  };
  const target = await loadLap(targetId);
  if (!target?.gameId || target.telemetry.length < 2) return { available: false, reason: "Target telemetry unavailable." };
  const gameId = target.gameId;
  const segments = await resolveLapSegments(target.trackId, gameId);
  if (!segments.length) return { available: false, reason: "No measured corner boundaries." };
  const coasts = coastAfterBrakeCorners({ gameId, telemetry: target.telemetry }, segments);
  const references = await sessionCornerReferences(target, roster, segments, coasts, loadLap);
  return { available: true, targetLap: target.lapNumber, coasts, references: { brake: references("brake"), line: references("line") }, allDecoded };
}

async function loadLapWithoutCaching(id: number): Promise<Recorded | null> {
  const alreadyCached = cacheGet(id) !== undefined;
  try {
    return await getLapById(id);
  } finally {
    if (!alreadyCached) cacheDelete(id);
  }
}

export const cornerCoachingJob: WorkerJob<CornerCoachingInput, CornerCoachingAnalysis> = {
  token: cornerCoaching,
  prepareLap: true,
  run: (input) => analyzeCornerCoaching(input, loadLapWithoutCaching),
};
