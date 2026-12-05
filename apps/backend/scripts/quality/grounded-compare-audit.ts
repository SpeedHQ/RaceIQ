import type { InputsCompareResult } from "@raceiq/assistant/ai/inputs-compare-prompt";

/** The compare renderer rounds A and B to 3 dp before subtracting, so its delta may differ from the prompt's rounded Δ by up to 1 ms. */
export const SEGMENT_DELTA_TOLERANCE_S = 0.0011;
/** The compare renderer omits a segment delta when either lap's segment time is missing (<= 0). */
export const isTimedSegment = (secondsA: number, secondsB: number) => secondsA > 0 && secondsB > 0;

export function auditGroundedCompare(prompt: string, report: InputsCompareResult, secondsA: number, secondsB: number, evidence: { name: string; coastAfterBrake?: true; cue: { kind: "brake" | "line"; phase: string; changeM: number; atM: number } | null }[]) {
  const blocks = [...prompt.matchAll(/^\[([^\]\n]+)\] \((?:corner|straight),[^\n]*\n(?:  [^\n]*\n?)+/gm)];
  const winner = secondsA < secondsB ? "A" : "B";
  const time = (v: number) => Number(v.toFixed(3));
  if (!blocks.length || blocks.length !== report.segments.length) throw Error("Incomplete segment coverage");
  const gap = time(Math.abs(time(secondsA) - time(secondsB)));
  const verdict = `Lap ${winner} is faster: ${gap} s. A: ${time(secondsA)} s; B: ${time(secondsB)} s.`;
  let missingTime = false, picks = 0;
  for (const [index, block] of blocks.entries()) {
    const row = report.segments[index];
    if (row.name !== block[1]) throw Error(`Wrong segment: ${row.name}`);
    const source = block[0];
    const times = source.match(/Δ=([+-]?[\d.]+)s A=([\d.]+)s B=([\d.]+)s/);
    if (!times) throw Error(`Missing timing: ${row.name}`);
    const timed = isTimedSegment(Number(times[2]), Number(times[3]));
    if (!timed) missingTime = true;
    if (timed ? row.deltaSeconds === undefined || Math.abs(row.deltaSeconds - Number(times[1])) > SEGMENT_DELTA_TOLERANCE_S : row.deltaSeconds !== undefined) throw Error(`Wrong segment time: ${row.name}`);
    const fields = [
      ["Distance at full throttle", "%", /\/full ([\d.]+)%/g], ["Minimum speed", "km/h", / speed: min ([\d.]+) km\/h/g],
      ["First braking point", "m", /brake_on @(—|\d+)m?/g], ["Last braking point", "m", /brake_off @(—|\d+)m?/g],
      ["Mean absolute steering", "%", /str \|avg\| ([\d.]+)%/g],
    ] as const;
    const facts = [...row.throttle.split("; "), ...row.brake.split("; "), row.steering];
    if (facts.length !== fields.length) throw Error(`Unexpected metric: ${row.name}`);
    for (const [i, [label, unit, pattern]] of fields.entries()) {
      const values = [...source.matchAll(pattern)].map(m => m[1] === "—" ? null : Number(m[1]));
      if (values.length !== 2) throw Error(`Missing fixture ${label}: ${row.name}`);
      const [a, b] = values, delta = a === null || b === null ? null : Number((a - b).toFixed(1));
      const value = (v: number | null) => v === null ? "—" : `${v} ${unit}`;
      const expected = `${label}: A ${value(a)}, B ${value(b)}${delta === null ? "" : ` (A−B: ${delta > 0 ? "+" : ""}${delta} ${unit === "%" ? "pp" : unit})`}`;
      if (facts[i] !== expected) throw Error(`Incorrect ${label}: ${row.name}`);
    }
    const measured = evidence.find(e => e.name === row.name);
    const target = winner === "A" ? "B" : "A";
    const cue = measured?.cue;
    const observation = measured?.coastAfterBrake && (!cue || cue.kind === "brake") ? "You coasted after releasing the brake, then reapplied throttle while turning. " : "";
    const tip = report.coaching.find(t => t.tip === row.name);
    if (!cue) {
      if (observation) {
        if (row.action !== `${observation}Keep the same brake marker and check whether the coast repeats. [${target}: ${row.name}]` || tip?.detail !== row.action || tip.targetLap !== target) throw Error(`Wrong detector-only experiment: ${row.name}`);
        picks++;
        continue;
      }
      if (tip || row.action !== "No change selected.") throw Error(`Unsupported action: ${row.name}`);
      continue;
    }
    const magnitude = Math.abs(cue.changeM);
    const phase = cue.phase === "apex" ? "the geometric apex" : `corner ${cue.phase}`;
    const instruction = cue.kind === "brake"
      ? `Try braking ${magnitude} m ${cue.changeM > 0 ? "later" : "earlier"} than your current marker.`
      : `Try a line ${magnitude} m ${cue.changeM > 0 ? "wider" : "tighter"} at ${phase}.`;
    const sourceTag = `[${target}→${winner} @ ${cue.atM} m: Δ ${cue.changeM > 0 ? "+" : ""}${cue.changeM} m]`;
    if (row.action !== `${observation}${row.name}: ${instruction} ${sourceTag}` || tip?.detail !== row.action || tip.targetLap !== target) throw Error(`Wrong direction, magnitude, phase or driver: ${row.name}`);
    picks++;
  }
  if (picks !== report.coaching.length || report.verdict !== verdict + (missingTime ? " Missing segment times cannot locate a gain." : "")) throw Error("Unsupported coaching or verdict");
  return { segmentMetricPairs: blocks.length * 5, segmentTimings: blocks.length, groundedTips: picks };
}
