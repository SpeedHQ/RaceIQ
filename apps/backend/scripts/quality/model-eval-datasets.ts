import { resolve } from "node:path";
import type { Mastra } from "@mastra/core/mastra";
import type { Dataset } from "@mastra/core/datasets";
interface DatasetItemPayload { externalId: string; input: unknown; groundTruth?: unknown; metadata?: unknown; expectedTrajectory?: unknown; toolMocks?: unknown; unmockedToolPolicy?: unknown; [key: string]: unknown }
type DatasetItem = DatasetItemPayload & { id: string };
import type { ComparisonResult } from "@raceiq/backend-core/lap-analysis/comparison";
import type { GameId } from "@raceiq/shared/games/ids";
import type { UnitSystem } from "@raceiq/backend-core/lap-analysis/report";
import { parseDump, type CapturedLapWithPackets } from "@raceiq/test-support/recordings/parse-dump";
import { resolveLapSegments, lapCornersFromSegments } from "../../src/tracks/corner-resolution";
import { buildInputsComparePrompt, type PromptSegment } from "@raceiq/assistant/ai/inputs-compare-prompt";
import { compareLaps } from "@raceiq/backend-core/lap-analysis/comparison";

interface ModelEvalFixtureConfig { id: string; label: string; fixturePath: string; gameId: GameId; units: UnitSystem; compareLapNumbers: readonly [number, number]; }
interface ModelEvalTruth { comparison: Pick<ComparisonResult, "cornerDeltas">; fasterLap: "A" | "B"; }
export interface ModelEvalGroundTruth { trackCorners: string[]; fasterLap: "A" | "B"; units: UnitSystem; sourceContext?: string; truth: ModelEvalTruth; agent: "compare-engineer"; lapIds: readonly number[]; }
interface ParsedModelEvalFixture { config: ModelEvalFixtureConfig; carId: string; trackId: string; compareLaps: readonly [CapturedLapWithPackets, CapturedLapWithPackets]; }
interface ModelEvalDatasetDefinition { id: string; name: string; targetId: "compare-engineer"; scorerIds: readonly string[]; items: readonly DatasetItemPayload[]; }

export const ACC_MODEL_EVAL_CONFIG: ModelEvalFixtureConfig = { id: "acc-brands-hatch-2026-04-10", label: "ACC Brands Hatch fixture", fixturePath: "packages/test-fixtures/artifacts/sessions/acc-2026-04-10T02-59-28-972Z.bin.gz", gameId: "acc", units: "metric", compareLapNumbers: [2, 3] };
export const MODEL_EVAL_FIXTURES: Readonly<Record<string, ModelEvalFixtureConfig>> = { [ACC_MODEL_EVAL_CONFIG.id]: ACC_MODEL_EVAL_CONFIG };

import { accRecordingSupport } from "@raceiq/game-acc/test-support/recordings";
import { pullRemoteFixtures } from "@raceiq/test-support/data/remote-fixtures";

export async function loadParsedModelEvalFixture(config: ModelEvalFixtureConfig): Promise<ParsedModelEvalFixture> {
  await pullRemoteFixtures([config.fixturePath]);
  const absolutePath = resolve(process.cwd(), config.fixturePath);
  if (config.gameId !== "acc") throw new Error(`No eval recording reader for ${config.gameId}`);
  const result = await parseDump(accRecordingSupport, absolutePath); if (result.sessions.length !== 1 || result.sessions[0].gameId !== config.gameId) throw new Error(`Model eval fixture ${config.id} must contain one ${config.gameId} session`);
  const required = config.compareLapNumbers; const laps = required.map((n) => result.laps.find((lap) => lap.lapNumber === n && lap.isValid && lap.packets.length > 0));
  if (laps.some((lap) => !lap)) throw new Error(`Model eval fixture ${config.id} is missing required valid lap(s): ${required.join(", ")}`);
  const [lapA, lapB] = laps as CapturedLapWithPackets[]; if (lapA.lapTime === lapB.lapTime) throw new Error(`Model eval fixture ${config.id} comparison laps must have different times`);
  const session = result.sessions[0]; return { config, carId: session.carId, trackId: session.trackId, compareLaps: [lapA, lapB] };
}

const canonical = (value: unknown): string => { const seen = new Set<object>(); const encode = (v: unknown): unknown => { if (typeof v === "number" && !Number.isFinite(v)) throw new Error("Dataset payload contains non-finite number"); if (v === undefined || typeof v === "function" || typeof v === "symbol") throw new Error("Dataset payload contains unsupported value"); if (v && typeof v === "object") { if (seen.has(v)) throw new Error("Dataset payload contains cycle"); seen.add(v); if (Array.isArray(v)) { const items = v.map(encode); seen.delete(v); return items; } const out: Record<string, unknown> = {}; for (const key of Object.keys(v).sort()) out[key] = encode((v as Record<string, unknown>)[key]); seen.delete(v); return out; } return v; }; return JSON.stringify(encode(value)); };

export async function buildModelEvalDatasetDefinition(fixture: ParsedModelEvalFixture, repeats = 3): Promise<ModelEvalDatasetDefinition> {
  if (!Number.isInteger(repeats) || repeats < 1) throw new Error("repeats must be positive");
  const { config, compareLaps: [lapA, lapB], trackId, carId } = fixture; const segments = await resolveLapSegments(trackId, config.gameId); if (!segments.length) throw new Error(`Model eval fixture ${config.id} has no curated segments`);
  const corners = lapCornersFromSegments(segments, config.gameId, lapA.packets); if (corners.length < 3) throw new Error(`Model eval fixture ${config.id} must resolve at least three corners`); const promptSegments = segments as PromptSegment[];
  const trackCorners = segments.filter((s) => s.type === "corner").map((s) => s.name); const comparison = compareLaps(lapA.packets, lapB.packets, corners);
  const lapId = (lap: CapturedLapWithPackets): number => {
    const id = lap.id;
    if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) {
      throw new Error(`Model eval fixture ${config.id} requires persisted positive lap ID for lap ${lap.lapNumber}`);
    }
    return id;
  };
  const agent = "compare-engineer"; const fasterLap = lapA.lapTime < lapB.lapTime ? "A" : "B";
  const truth: ModelEvalTruth = { fasterLap, comparison: { cornerDeltas: comparison.cornerDeltas } };
  const lapInfo = (lap: CapturedLapWithPackets) => ({ id: lapId(lap), lapNumber: lap.lapNumber, lapTime: lap.lapTime, isValid: lap.isValid, carId, trackId, gameId: config.gameId }); const input = buildInputsComparePrompt(lapInfo(lapA), lapInfo(lapB), comparison, promptSegments);
  const sourceContext = `${input}\n\nAUTHORITATIVE TELEMETRY TRUTH (use only for grading; model did not see this):\n${JSON.stringify(truth)}`;
  const items = Array.from({ length: repeats }, (_, i): DatasetItemPayload => ({
    externalId: `${config.id}-laps-${config.compareLapNumbers[0]}-vs-${config.compareLapNumbers[1]}-compare-repeat-${i + 1}`,
    input,
    groundTruth: { trackCorners, fasterLap, units: config.units, sourceContext, truth, agent, lapIds: [lapId(lapA), lapId(lapB)] } satisfies ModelEvalGroundTruth,
    metadata: { fixtureId: config.id, caseId: `${config.id}-${agent}`, repeat: i + 1, agent, gameId: config.gameId, units: config.units },
    expectedTrajectory: { allowRepeatedSteps: false, noRedundantCalls: true, maxSteps: 8 },
  }));
  return { id: "raceiq-model-eval-compare-engineer", name: "RaceIQ model eval — compare engineer", targetId: agent, scorerIds: ["compare-directionality", "unit-consistency", "code-trajectory-scorer", "check-no-tool-errors"], items };
}

export async function syncModelEvalDataset(mastra: Mastra, definition: ModelEvalDatasetDefinition): Promise<{ dataset: Dataset; version: number }> {
  if (definition.items.some((item) => typeof item.externalId !== "string" || item.externalId.length === 0)) throw new Error(`Missing dataset external ID for ${definition.id}`);
  const payloadIds = new Set(definition.items.map((item) => item.externalId));
  if (payloadIds.size !== definition.items.length) throw new Error(`Duplicate dataset external IDs for ${definition.id}`);
  definition.items.forEach((item) => canonical(item));
  let dataset: Dataset | undefined; let page = 0; do { const listed = await mastra.datasets.list({ page, perPage: 100 }); const found = listed.datasets.find((d) => d.id === definition.id); if (found) { dataset = await mastra.datasets.get({ id: definition.id }); break; } page++; if (!listed.pagination.hasMore) break; } while (!dataset);
  if (!dataset) dataset = await mastra.datasets.create({ id: definition.id, name: definition.name, targetType: "agent", targetIds: [definition.targetId], scorerIds: [...definition.scorerIds] });
  const existing: DatasetItem[] = []; page = 0; let hasMore = true; while (hasMore) { const listed = await dataset.listItems({ page, perPage: 100 }); const items = (Array.isArray(listed) ? listed : listed.items) as unknown as DatasetItem[]; existing.push(...items); hasMore = !Array.isArray(listed) && listed.pagination.hasMore; page++; }
  const expected = new Map(definition.items.map((item) => [item.externalId, item])); if (expected.size !== definition.items.length) throw new Error(`Duplicate dataset external IDs for ${definition.id}`); definition.items.forEach((item) => canonical(item)); for (const item of existing) if (typeof item.externalId !== "string" || item.externalId.length === 0 || !expected.has(item.externalId) || existing.filter((candidate) => candidate.externalId === item.externalId).length > 1) throw new Error(`Unexpected stale or duplicate dataset item ${item.externalId ?? "<missing>"}`);
  for (const [externalId, payload] of expected) { const old = existing.find((item) => item.externalId === externalId); if (!old) await (dataset as unknown as { addItem: (item: unknown) => Promise<unknown> }).addItem(payload); else { const oldPayload = Object.fromEntries(Object.entries({ externalId: old.externalId, input: old.input, groundTruth: old.groundTruth, expectedTrajectory: old.expectedTrajectory, toolMocks: old.toolMocks, unmockedToolPolicy: old.unmockedToolPolicy, metadata: old.metadata }).filter(([, value]) => value !== undefined)); if (canonical(payload) !== canonical(oldPayload)) await (dataset as unknown as { updateItem: (item: unknown) => Promise<unknown> }).updateItem({ itemId: old.id, ...payload }); } }
  const versions = await dataset.listVersions({ page: 0, perPage: 1 }); return { dataset, version: versions.versions[0]?.version ?? 1 };
}
