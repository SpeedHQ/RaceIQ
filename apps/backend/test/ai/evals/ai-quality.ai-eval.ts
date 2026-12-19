/**
 * AI quality regression gate.
 *
 * Runs each fixture through the relevant agent, then scores the output with
 * deterministic scorers. Fails the build if any scorer drops below the
 * threshold in `mastra/evals/index.ts::SCORER_THRESHOLDS`.
 *
 * Skipped entirely when:
 *   - No API key saved for the evaluation provider in Settings.
 *   - No fixture zip files present — scaffolding ships without packets so
 *     contributors can opt in by exporting their own laps.
 */
import { describe, test, expect, beforeAll } from "bun:test";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../src/games/init";
import { buildAnalystPrompt } from "@raceiq/assistant/ai/analyst-prompt";
import { AnalystOutputSchema } from "@raceiq/game-sdk/ai/output-schema";
import { compareLapHeader } from "@raceiq/assistant/ai/compare-engineer";
import { resolveCarName } from "@raceiq/game-catalogs/racing/cars/resolve-name";
import { resolveTrackName } from "@raceiq/game-catalogs/racing/tracks/resolve-name";
import {
  buildEvalLapAnalystAgent,
  buildEvalCompareEngineerAgent,
  getEvalApiKey,
  resolveEvalModelId,
} from "@raceiq/assistant/mastra/evals/eval-agents";
import {
  listLapFixtures,
  listComparePairFixtures,
  loadLapPackets,
  type LapFixture,
  type ComparePairFixture,
} from "@raceiq/assistant/mastra/evals/fixtures";
import {
  analystScorers,
  compareScorers,
  judgeScorers,
  scoreOutput,
  SCORER_THRESHOLDS,
  type ScoreResult,
} from "@raceiq/assistant/mastra/evals/index";

const evalApiKey = await getEvalApiKey();
const describeIf = evalApiKey ? describe : describe.skip;

const lapPacketsById = new Map(
  await Promise.all(
    listLapFixtures().map(async (fx) => [fx.id, await loadLapPackets(fx.__file, fx.packetsPath, fx.packetsEntry)] as const),
  ),
);
const comparePacketsById = new Map(
  await Promise.all(
    listComparePairFixtures().map(
      async (fx) =>
        [
          fx.id,
          [
            await loadLapPackets(fx.__file, fx.lapA.packetsPath, fx.lapA.packetsEntry),
            await loadLapPackets(fx.__file, fx.lapB.packetsPath, fx.lapB.packetsEntry),
          ],
        ] as const,
    ),
  ),
);

/**
 * Model-graded (LLM-as-judge) scorers only run when a local LM Studio judge
 * is reachable. Opt in with EVAL_LOCAL_JUDGE=1 (LM Studio serving
 * google/gemma-4-e2b at http://localhost:1234/v1 — override via
 * EVAL_JUDGE_BASE_URL / EVAL_JUDGE_MODEL). The same `judgeScorers` array is
 * reused by the setup-engineer eval below — one faithfulness judge, both agents.
 */
const HAS_LOCAL_JUDGE = process.env.EVAL_LOCAL_JUDGE === "1";

beforeAll(() => {
  initGameAdapters();
  initServerGameAdapters();
});

describeIf("AI quality — Lap Analyst", () => {
  const fixtures = listLapFixtures();
  if (fixtures.length === 0) {
    test.skip("no fixtures registered in packages/test-fixtures/ai-fixtures/laps/", () => {});
    return;
  }

  for (const fx of fixtures) {
    const packets = lapPacketsById.get(fx.id) ?? null;
    const hasPackets = packets !== null && packets.length > 0;
    const runOrSkip = hasPackets ? test : test.skip;

    runOrSkip(`${fx.id} (model=${resolveEvalModelId()})`, async () => {
      const prompt = buildAnalystPrompt(
        { ...fx.lap, gameId: fx.game },
        packets!,
        deriveCornerDefs(fx),
        fx.units,
      );
      const agent = buildEvalLapAnalystAgent(evalApiKey!);
      const response = await agent.generate(prompt, {
        structuredOutput: {
          schema: AnalystOutputSchema,
          jsonPromptInjection: "auto",
        },
      });
      const output = JSON.stringify(response.object ?? {});

      const groundTruth = {
        slowestCorners: fx.expected.slowestCorners,
        trackCorners: fx.expected.trackCorners,
        units: fx.units,
        // Source the judge grades against: the exact prompt the agent saw.
        sourceContext: prompt,
      };

      const scorers = HAS_LOCAL_JUDGE ? [...analystScorers, ...judgeScorers] : analystScorers;
      const results = await Promise.all(
        scorers.map((s) => scoreOutput(s, output, groundTruth)),
      );

      reportScores(fx.id, results);
      for (const r of results) {
        expect(r.score, `${fx.id} · ${r.id} — ${r.reason}`).toBeGreaterThanOrEqual(
          SCORER_THRESHOLDS[r.id] ?? 0.5,
        );
      }
    }, 180_000);
  }
});

describeIf("AI quality — Compare Engineer", () => {
  const fixtures = listComparePairFixtures();
  if (fixtures.length === 0) {
    test.skip("no fixtures registered in packages/test-fixtures/ai-fixtures/compare-pairs/", () => {});
    return;
  }

  for (const fx of fixtures) {
    const [packetsA, packetsB] = comparePacketsById.get(fx.id) ?? [null, null];
    const hasPackets = packetsA && packetsB && packetsA.length > 0 && packetsB.length > 0;
    const runOrSkip = hasPackets ? test : test.skip;

    runOrSkip(`${fx.id} (model=${resolveEvalModelId()})`, async () => {
      const prompt = buildMinimalComparePrompt(fx, packetsA!, packetsB!);
      const agent = buildEvalCompareEngineerAgent(fx.units, evalApiKey!);
      const response = await agent.generate(prompt);
      const output = response.text ?? "";

      const groundTruth = {
        fasterLap: fx.expected.fasterLap,
        trackCorners: fx.expected.trackCorners,
        units: fx.units,
      };

      const results = await Promise.all(
        compareScorers.map((s) => scoreOutput(s, output, groundTruth)),
      );

      reportScores(fx.id, results);
      for (const r of results) {
        expect(r.score, `${fx.id} · ${r.id} — ${r.reason}`).toBeGreaterThanOrEqual(
          SCORER_THRESHOLDS[r.id] ?? 0.5,
        );
      }
    }, 180_000);
  }
});

/**
 * Derive minimal CornerDef[] for the analyst prompt from the fixture's
 * trackCorners list. Distances are synthetic (evenly spaced) — good enough
 * for labeling; the real distances come from the per-track corner index
 * which is out of scope for Phase 1 evals.
 */
function deriveCornerDefs(fx: LapFixture) {
  const corners = fx.expected.trackCorners;
  return corners.map((label, i) => ({
    index: i,
    label,
    distanceStart: (i / corners.length) * 1000,
    distanceEnd: ((i + 1) / corners.length) * 1000,
  }));
}

function buildMinimalComparePrompt(
  fx: ComparePairFixture,
  packetsA: TelemetryPacket[],
  packetsB: TelemetryPacket[],
): string {
  const trackName = resolveTrackName(fx.lapA.trackId, fx.game);
  const carA = resolveCarName(fx.lapA.carId, fx.game);
  const carB = resolveCarName(fx.lapB.carId, fx.game);
  const finalDelta = fx.lapA.lapTime - fx.lapB.lapTime;
  const header = compareLapHeader(trackName, carA, carB, fx.lapA, fx.lapB, finalDelta);

  const inputSummary = (pkts: typeof packetsA, label: string) => {
    const avgThrottle = pkts.reduce((s, p) => s + (p.Accel ?? 0), 0) / pkts.length;
    const avgBrake = pkts.reduce((s, p) => s + (p.Brake ?? 0), 0) / pkts.length;
    const topSpeed = Math.max(...pkts.map((p) => p.Speed ?? 0));
    return `${label}: avg throttle ${avgThrottle.toFixed(1)}, avg brake ${avgBrake.toFixed(1)}, top speed ${topSpeed.toFixed(1)}`;
  };

  return `${header}

--- LAP SUMMARY ---
${inputSummary(packetsA, "Lap A")}
${inputSummary(packetsB, "Lap B")}

Which lap is faster, and where is time being gained? Coach the slower lap.`;
}

function reportScores(fixtureId: string, results: ScoreResult[]) {
  const row = results.map((r) => `${r.id}=${r.score.toFixed(2)}`).join("  ");
  console.log(`  [eval] ${fixtureId}  ${row}`);
}
