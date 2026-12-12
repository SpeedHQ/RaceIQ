import { createScorer } from "@mastra/core/evals";

const CLAIM_RE =
	/(-?\d+(?:[.,]\d+)?)\s?(laps?|stops?|sec|s|L|%)(?![A-Za-z])/g;
const NUMBER_RE = /-?\d+(?:\.\d+)?/g;

export interface StrategyGroundingResult {
	total: number;
	grounded: number;
	ungrounded: string[];
	score: number;
}

function sourceNumbers(sources: unknown): number[] {
	const blob = typeof sources === "string" ? sources : JSON.stringify(sources);
	return (blob?.match(NUMBER_RE) ?? []).map(Number);
}

function decimalsOf(raw: string): number {
	const fraction = raw.split(/[.,]/)[1];
	return fraction ? fraction.length : 0;
}

export function scoreStrategyGrounding(
	text: string,
	sources: unknown,
): StrategyGroundingResult {
	const pool = sourceNumbers(sources);
	const ungrounded: string[] = [];
	let total = 0;
	for (const match of text.matchAll(CLAIM_RE)) {
		const raw = match[1] as string;
		const value = Number(raw.replace(",", "."));
		const tolerance = 0.5 * 10 ** -decimalsOf(raw) + 1e-9;
		const candidates = match[2] === "%" ? [value, value / 100] : [value];
		const scales = match[2] === "%" ? [1, 0.01] : [1];
		total++;
		const found = pool.some((n) =>
			candidates.some((c, i) => Math.abs(n - c) <= tolerance * (scales[i] ?? 1)),
		);
		if (!found) ungrounded.push(match[0]);
	}
	const grounded = total - ungrounded.length;
	return { total, grounded, ungrounded, score: total === 0 ? 1 : grounded / total };
}

/**
 * Fraction of unit-bearing numeric claims in the strategist's answer that
 * appear in tool outputs or the posted draft. Ground truth carries those sources.
 */
export const strategyGroundingScorer = createScorer({
	id: "strategy-grounding",
	description:
		"Fraction of strategy numbers (laps, L, %, s, stops) in the answer found in tool outputs or draft context",
})
	.generateScore(({ run }) =>
		scoreStrategyGrounding(String(run.output ?? ""), run.groundTruth).score,
	)
	.generateReason(({ run, score }) => {
		const result = scoreStrategyGrounding(String(run.output ?? ""), run.groundTruth);
		return `${result.grounded}/${result.total} numeric claims grounded (score ${score.toFixed(2)})${
			result.ungrounded.length ? `; ungrounded: ${result.ungrounded.join(", ")}` : ""
		}`;
	});
