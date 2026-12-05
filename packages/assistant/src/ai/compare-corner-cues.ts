import type { AlignedTrace } from "@raceiq/backend-core/lap-analysis/comparison";

export type CornerPhase = "entry" | "apex" | "exit";
export type CornerCue = { kind: "brake" | "line"; phase: CornerPhase; changeM: number; atM: number };
type LineSource = { gameId?: string | null; source?: string | null };

export function lineCuesAvailable(target: LineSource, reference: LineSource) {
  return target.source !== "motec" && reference.source !== "motec" && target.gameId !== "iracing";
}

function entryOnset(brake: number[], distances: number[], from: number, end: number) {
  if (!(brake[from] <= 0.05)) return null;
  let onset: number | null = null;
  for (let i = from + 1; i <= end; i++) {
    if (!(brake[i - 1] <= 0.05 && brake[i] > 0.05)) continue;
    const start = i;
    let peak = brake[i];
    while (i < end && brake[i + 1] > 0.05) peak = Math.max(peak, brake[++i]);
    if (peak < 0.15 || distances[i] - distances[start] < 3) continue;
    if (onset !== null) return null;
    onset = distances[start];
  }
  return onset;
}

export function measuredCornerCues(target: AlignedTrace, reference: AlignedTrace, distances: number[], lo: number, hi: number, approach: number, worldPositions: boolean, includeCloseLines = false): CornerCue[] {
  const cues: CornerCue[] = [];
  const end = hi - 1, length = distances[end] - distances[lo];
  if (!(length >= 20)) return cues;
  const entryEnd = lo + Math.floor((end - lo) / 3);
  const a = entryOnset(target.brake, distances, approach, entryEnd), b = entryOnset(reference.brake, distances, approach, entryEnd);
  if (a !== null && b !== null && Math.abs(a - b) >= 2 && Math.abs(a - b) <= 30) cues.push({ kind: "brake", phase: "entry", changeM: Math.round(b - a), atM: Math.round(a) });
  if (!worldPositions) return cues;
  const x = (i: number) => (reference.posX[i] + target.posX[i]) / 2;
  const z = (i: number) => (reference.posZ[i] + target.posZ[i]) / 2;
  const dx = x(end) - x(lo), dz = z(end) - z(lo), chord = Math.hypot(dx, dz);
  if (!(chord > 8)) return cues;
  let apex = lo, bend = 0, min = 0, max = 0;
  for (let i = lo; i <= end; i++) {
    for (const trace of [reference, target]) {
      const px = trace.posX[i], pz = trace.posZ[i];
      if (!Number.isFinite(px) || !Number.isFinite(pz) || (px === 0 && pz === 0)) return cues;
      if (i >= lo + 6 && trace.sourceIndices[i] === trace.sourceIndices[i - 6]) return cues;
      if (i > lo && Math.hypot(px - trace.posX[i - 1], pz - trace.posZ[i - 1]) > 3 * (distances[i] - distances[i - 1])) return cues;
    }
    const offset = (dx * (z(i) - z(lo)) - dz * (x(i) - x(lo))) / chord;
    min = Math.min(min, offset); max = Math.max(max, offset);
    if (Math.abs(offset) > Math.abs(bend)) { bend = offset; apex = i; }
  }
  if (Math.abs(bend) < 2 || Math.min(-min, max) > 0.2 * Math.abs(bend) || apex - lo < 6 || end - apex < 6) return cues;
  for (const [phase, index] of [["entry", Math.round(lo + (apex - lo) / 3)], ["apex", apex], ["exit", Math.round(end - (end - apex) / 3)]] as const) {
    let sum = 0, lowest = Infinity, highest = -Infinity;
    for (let i = index - 1; i <= index + 1; i++) {
      const tx = target.posX[i + 1] - target.posX[i - 1], tz = target.posZ[i + 1] - target.posZ[i - 1];
      const rx = reference.posX[i + 1] - reference.posX[i - 1], rz = reference.posZ[i + 1] - reference.posZ[i - 1];
      const norm = Math.hypot(tx + rx, tz + rz), nt = Math.hypot(tx, tz), nr = Math.hypot(rx, rz);
      if (!(nt > 0.5 && nr > 0.5 && (tx * rx + tz * rz) / (nt * nr) > 0.95)) break;
      const sx = reference.posX[i] - target.posX[i], sz = reference.posZ[i] - target.posZ[i];
      if (Math.abs((sx * (tx + rx) + sz * (tz + rz)) / norm) > 1.5 || Math.hypot(sx, sz) > 8) break;
      const lateral = Math.sign(bend) * ((tx + rx) * sz - (tz + rz) * sx) / norm;
      lowest = Math.min(lowest, lateral); highest = Math.max(highest, lateral); sum += lateral;
      if (i === index + 1 && highest - lowest <= 0.5 && (includeCloseLines || Math.abs(sum / 3) >= 0.5)) cues.push({ kind: "line", phase, changeM: Number((sum / 3).toFixed(1)), atM: Math.round(distances[index]) });
    }
  }
  return cues;
}
