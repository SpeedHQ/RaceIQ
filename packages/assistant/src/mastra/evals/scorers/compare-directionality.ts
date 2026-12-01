import { createScorer } from "@mastra/core/evals";

/**
 * Binary scorer for Compare Engineer output. Does the analysis correctly
 * identify which of the two laps is faster?
 *
 * Compare output is free-form prose, so we scan for "Lap A is faster" /
 * "Lap B is faster" / "Lap A gains time" / equivalent phrasing and check the
 * lap-level verdict against the fixture's `groundTruth.fasterLap`. An explicit
 * overall claim wins over corner-level claims ("Lap B is quicker through T3").
 */
export const compareDirectionalityScorer = createScorer({
  id: "compare-directionality",
  description: "Compare Engineer correctly identifies the faster lap",
})
  .generateScore(({ run }) => {
    const expected = run.groundTruth?.fasterLap as "A" | "B" | undefined;
    if (!expected) return 1;

    const claimed = claimedFasterLap(run.output);
    if (!claimed) return 0;
    return claimed === expected ? 1 : 0;
  })
  .generateReason(({ run }) => {
    const expected = run.groundTruth?.fasterLap as "A" | "B" | undefined;
    const claimed = claimedFasterLap(run.output);
    if (!expected) return "no ground truth set";
    if (!claimed) return "model did not clearly identify a faster lap";
    return claimed === expected
      ? `correct: faster = Lap ${expected}`
      : `wrong: model said Lap ${claimed}, fixture says Lap ${expected}`;
  });

export function claimedFasterLap(output: unknown): "A" | "B" | null {
  if (typeof output === "object" && output !== null && "verdict" in output) {
    return claimedFasterLap(output.verdict);
  }
  if (typeof output !== "string") return null;
  if (output.trimStart().startsWith("{")) {
    try { return claimedFasterLap(JSON.parse(output)); } catch { return null; }
  }
  const pattern = /\bLap\s+([AB])\s+(?:(?:(?:is|was|stays|runs|proves|ends up|finishes)\s+)?(?:(?:the|overall|clearly|slightly|consistently|by)\s+)*(?:\d+(?:\.\d+)?\s*(?:seconds?|secs?|s)\s+)?(faster|quicker|ahead|slower|behind)\b|gains?\s+time\b)/gi;
  const overall = new Set<"A" | "B">();
  const lapLevel = new Set<"A" | "B">();
  for (const match of output.matchAll(pattern)) {
    const rest = output.slice(match.index! + match[0].length);
    const clause = rest.split(/(?<!\d)\.|\.(?!\d)|[;,\n]|\b(?:but|while|and|whereas)\b/i)[0];
    // A lap time directly after the claim ("faster at 1:37.9") names the whole lap; elapsed times ("at 0:45 into the lap") do not.
    const quotesLapTime = /^\s*(?:at|on|with|,)?\s*\d+:\d{2}(?:\.\d+)?(?!\d|\.\d|\s*into\b)/i.test(rest);
    const isOverall = quotesLapTime || /\boverall\b/i.test(match[0]) || /\b(?:overall|over the lap|on the lap|lap times?|in total|across the lap)\b/i.test(clause);
    if (!isOverall && /\b(?:through|at|into|in|out of|exiting|entering|around|T\d+|turns?|corners?|sectors?|segments?|straights?|braking|apex|entry|exit|chicane|hairpin)\b/i.test(clause)) continue;
    const lap = match[1].toUpperCase() === "A" ? "A" : "B";
    (isOverall ? overall : lapLevel).add(/slower|behind/i.test(match[2] ?? "") ? (lap === "A" ? "B" : "A") : lap);
  }
  const winners = overall.size ? overall : lapLevel;
  return winners.size === 1 ? [...winners][0] : null;
}
