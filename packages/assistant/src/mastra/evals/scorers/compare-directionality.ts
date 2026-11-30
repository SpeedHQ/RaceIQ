import { createScorer } from "@mastra/core/evals";

/**
 * Binary scorer for Compare Engineer output. Does the analysis correctly
 * identify which of the two laps is faster?
 *
 * Compare output is free-form prose, so we scan for "Lap A is faster" /
 * "Lap B is faster" / equivalent phrasing and check against the fixture's
 * `groundTruth.fasterLap`.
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
  const pattern = /\bLap\s+([AB])\s+(?:(?:is|was|stays|runs|proves|ends up|finishes)\s+)?(?:(?:the|overall|clearly|slightly|consistently|by)\s+)*(?:\d+(?:\.\d+)?\s*(?:seconds?|secs?|s)\s+)?(faster|quicker|ahead|slower|behind)\b/gi;
  const winners = new Set<"A" | "B">();
  for (const match of output.matchAll(pattern)) {
    const lap = match[1].toUpperCase() === "A" ? "A" : "B";
    winners.add(/slower|behind/i.test(match[2]) ? (lap === "A" ? "B" : "A") : lap);
  }
  return winners.size === 1 ? [...winners][0] : null;
}
