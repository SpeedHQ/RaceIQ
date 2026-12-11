import assert from "node:assert/strict";
import { Mastra } from "@mastra/core";
import { createScorer } from "@mastra/core/evals";
import { MastraServer } from "@mastra/hono";
import { LibSQLStore } from "@mastra/libsql";
import { Hono } from "hono";
import { COACHING_SCENARIO_COUNT } from "./coaching-luna-scenarios";

interface Observation { surface: string; scenario: string; selection: boolean; grounded: boolean; expected: unknown; answer: string }
const observations: Observation[] = (await Bun.stdin.text()).trim().split("\n").map(line => JSON.parse(line));
assert.equal(observations.length, COACHING_SCENARIO_COUNT, 'Incomplete live route run');
const store = process.env.MASTRA_STORAGE_URL!;
const scorer = (key: 'selection' | 'grounded', description: string) => createScorer({ id: key, description }).generateScore(({ run }) => Number((run.output as Observation)?.[key] === true));
const scoring = { selection: scorer('selection', 'Route selected the expected corner reference or correctly returned none.'), grounded: scorer('grounded', 'Answer passed the evidence and behavior checks for this scenario.') };
const mastra = new Mastra({ storage: new LibSQLStore({ id: 'coaching-eval', url: store }), scorers: scoring });
const id = 'raceiq-luna-corner-coaching';
const datasets = await mastra.datasets.list({ page: 0, perPage: 1000 });
const dataset = datasets.datasets.some(d => d.id === id) ? await mastra.datasets.get({ id }) : await mastra.datasets.create({ id, name: 'Luna corner coaching — route evidence', targetType: 'workflow', scorerIds: Object.keys(scoring) });
const existing = await dataset.listItems({ page: 0, perPage: 1000 });
const items = Array.isArray(existing) ? existing : existing.items;
const outputs = new Map<string, Observation>();
for (const result of observations) {
  const key = `${result.surface}: ${result.scenario}`;
  assert(!outputs.has(key), `Duplicate case: ${key}`);
  outputs.set(key, result);
  const item = items.find(i => i.externalId === key);
  const payload = { input: key, groundTruth: result.expected };
  if (!item) await dataset.addItem({ externalId: key, ...payload });
  else if (JSON.stringify(item.groundTruth) !== JSON.stringify(result.expected)) await dataset.updateItem({ itemId: item.id, ...payload });
}
const experiment = await dataset.startExperiment({ task: ({ input }) => { const result = outputs.get(String(input)); if (!result) throw Error(`Missing route result: ${input}`); return result; }, scorers: Object.keys(scoring), metadata: { modelId: 'gpt-6-luna', source: 'RaceIQ HTTP routes' }, maxConcurrency: 1, maxRetries: 0 });
console.log(`Studio dataset ${id}, experiment ${experiment.experimentId}, store ${store}`);
const api = new Hono();
await new MastraServer({ app: api as never, mastra, prefix: '/studio-api' }).init();
const response = await api.request(`/studio-api/datasets/${id}/experiments/${experiment.experimentId}/results?perPage=100`);
assert.equal(response.status, 200, await response.clone().text());
const results = (await response.json() as { results: { output?: Observation }[] }).results;
assert.equal(results.length, outputs.size);
assert(results.every(r => r.output && outputs.has(`${r.output.surface}: ${r.output.scenario}`)));
const scores = await (await mastra.getStorage()!.getStore('scores'))!.listScoresByRunId({ runId: experiment.experimentId, pagination: { page: 0, perPage: 100 } });
for (const key of ['selection', 'grounded'] as const) {
  const rows = scores.scores.filter(s => s.scorerId === key);
  const passed = rows.filter(s => s.score === 1).length;
  assert.equal(rows.length, outputs.size);
  assert.equal(passed, observations.filter(r => r[key]).length);
  console.log(`Studio ${key}: ${passed}/${rows.length}`);
}
