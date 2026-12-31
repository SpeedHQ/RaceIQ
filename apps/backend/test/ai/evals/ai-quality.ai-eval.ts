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
import { compareLapHeader } from "@raceiq/assistant/ai/compare-engineer";
import { resolveCarName } from "@raceiq/game-catalogs/racing/cars/resolve-name";
import { resolveTrackName } from "@raceiq/game-catalogs/racing/tracks/resolve-name";
import {
  buildEvalCompareEngineerAgent,
  getEvalApiKey,
  resolveEvalModelId,
} from "@raceiq/assistant/mastra/evals/eval-agents";
import {
  listComparePairFixtures,
  loadLapPackets,
  type ComparePairFixture,
} from "@raceiq/assistant/mastra/evals/fixtures";
import {
  compareScorers,
  scoreOutput,
  SCORER_THRESHOLDS,
  type ScoreResult,
} from "@raceiq/assistant/mastra/evals/index";
import { comparePromptWithSummaries } from "../../../scripts/quality/eval-prompts";

const evalApiKey = await getEvalApiKey();
const describeIf = evalApiKey ? describe : describe.skip;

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

beforeAll(() => {
  initGameAdapters();
  initServerGameAdapters();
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

      expectScores(fx.id, results);
    }, 180_000);
  }
});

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
  return comparePromptWithSummaries(header, packetsA, packetsB);
}

function expectScores(fixtureId: string, results: ScoreResult[]): void {
  const row = results.map((r) => `${r.id}=${r.score.toFixed(2)}`).join("  ");
  console.log(`  [eval] ${fixtureId}  ${row}`);
  for (const r of results) {
    expect(r.score, `${fixtureId} · ${r.id} — ${r.reason}`).toBeGreaterThanOrEqual(
      SCORER_THRESHOLDS[r.id] ?? 0.5,
    );
  }
}
