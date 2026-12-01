import type { InputsCompareResult } from "@raceiq/assistant/ai/inputs-compare-prompt";
import { SEGMENT_DELTA_TOLERANCE_S, isTimedSegment } from "./grounded-compare-audit";

type Finding = { segment: string; check: string; status: "supported" | "incorrect" | "ungraded"; claim: string; evidence: string };

export function auditCompareClaims(prompt: string, report: InputsCompareResult): Finding[] {
  const findings: Finding[] = [];
  const blocks = new Map([...prompt.matchAll(/^\[([^\]\n]+)\] \((?:corner|straight),[^\n]*\n(?:  [^\n]*\n?)+/gm)].map(match => [match[1], match[0]]));
  if (!blocks.size) throw new Error("No telemetry segments in fixture prompt");
  for (const row of report.segments) {
    const block = blocks.get(row.name);
    const add = (check: string, status: Finding["status"], claim: string, evidence: string) => findings.push({ segment: row.name, check, status, claim, evidence });
    if (!block) {
      add("segment", "incorrect", row.name, "Not in supplied segment roster");
      continue;
    }
    const timing = block.match(/Δ=([+-]?\d+\.\d+)s A=(\d+\.\d+)s B=(\d+\.\d+)s/);
    if (!timing) throw new Error(`Missing source timing: ${row.name}`);
    const noTiming = !isTimedSegment(Number(timing[2]), Number(timing[3]));
    const timingCorrect = row.deltaSeconds === undefined ? noTiming : !noTiming && Math.abs(row.deltaSeconds - Number(timing[1])) <= SEGMENT_DELTA_TOLERANCE_S;
    add("segment delta", timingCorrect ? "supported" : "incorrect", String(row.deltaSeconds), timing[0]);
    for (const claim of [row.throttle, row.brake, row.steering, row.action]) {
      if (noTiming && /(?:gain(?:ed|s)?|los(?:t|es)|costs?|sav(?:ed|es))\b[^.!?]{0,35}\b\d+(?:\.\d+)?\s*(?:s\b|seconds?)/i.test(claim)) {
        add("time attribution", "incorrect", claim, "A segment time is missing; measured gain is unavailable");
      }
    }
    const pct = [...block.matchAll(/^  ([AB]): thr [^\n]*?\/full (\d+\.\d+)%/gm)].map(m => Number(m[2]));
    if (pct.length !== 2) throw new Error(`Missing throttle percentages: ${row.name}`);
    const evidence = `Full throttle: A ${pct[0]}%, B ${pct[1]}%`;
    const subject = row.throttle.match(/\bLap ([AB])\b/i)?.[1].toUpperCase();
    const direction = row.throttle.match(/full[- ]throttle(?: duration)?\s+(less|more) often|\b(longer|shorter|higher|lower|more|less)\s+(?:time |distance )?(?:at |on |spent at )?full[- ]throttle/i);
    const measured = row.throttle.match(/^Distance at full throttle: A ([\d.]+) %, B ([\d.]+) % \(A−B: ([+-]?[\d.]+) pp\)/);
    if (measured) {
      const correct = Number(measured[1]) === pct[0] && Number(measured[2]) === pct[1] && Math.abs(Number(measured[3]) - (pct[0] - pct[1])) < 0.001;
      add("full throttle comparison", correct ? "supported" : "incorrect", row.throttle, evidence);
    } else if (subject && direction) {
      const actual = subject === "A" ? pct[0] - pct[1] : pct[1] - pct[0];
      const sign = /^(?:more|longer|higher)$/i.test(direction[1] ?? direction[2]) ? 1 : -1;
      add("full throttle comparison", Math.sign(actual) === sign ? "supported" : "incorrect", row.throttle, evidence);
    } else add("full throttle comparison", "ungraded", row.throttle, evidence);
    const events = [...block.matchAll(/^  ([AB]) events: [^\n]*?full_throttle @(\d+)m, lift_off_throttle @(\d+)m/gm)];
    const recovery = row.throttle.match(/\b(?:return(?:s|ed)?|back) to full throttle (?:at|by) (\d+)\s*m/i);
    const relevant = /both laps/i.test(row.throttle) ? events : events.filter(m => m[1] === subject);
    const prior = recovery && relevant.some(m => Number(m[2]) === Number(recovery[1]) && Number(m[2]) < Number(m[3]));
    add("post-lift recovery", prior ? "incorrect" : "ungraded", row.throttle, events.map(m => `${m[1]}: first full throttle ${m[2]}m, lift ${m[3]}m`).join("; ") || "No paired events");
  }
  return findings;
}
