import { describe, expect, test } from "bun:test";
import { scoreStrategyGrounding } from "../../src/mastra/evals/scorers/strategy-grounding";

const sources = {
	simulate_plan: { stints: [{ endLap: 18, fuelL: 42.5 }], stops: 2, wearPct: 31 },
	draft: { totalLaps: 52, lapSeconds: 91.3 },
};

describe("strategy-grounding", () => {
	test("grounded claims score 1", () => {
		const r = scoreStrategyGrounding(
			"Pit on lap 18 laps, load 42.5 L, 2 stops, 31% wear, 91.3 s pace.",
			sources,
		);
		expect(r.score).toBe(1);
	});

	test("rounding to displayed precision is grounded", () => {
		expect(scoreStrategyGrounding("about 42 L and 91 s", sources).score).toBe(1);
	});

	test("invented number lowers score", () => {
		const r = scoreStrategyGrounding("2 stops, 77 laps", sources);
		expect(r.score).toBe(0.5);
		expect(r.ungrounded).toEqual(["77 laps"]);
	});

	test("unitless numbers ignored", () => {
		expect(scoreStrategyGrounding("Turn 3 and stint 9 look fine", sources).score).toBe(1);
	});
});
