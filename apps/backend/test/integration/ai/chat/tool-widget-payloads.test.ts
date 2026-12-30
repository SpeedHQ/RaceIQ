import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { deleteChatLineage, tuneSessionThreadId } from "@raceiq/assistant/ai/chat-agent";
import { getActiveRun } from "@raceiq/assistant/ai/chat-run-registry";
import { insertSession, updateSessionRawFile } from "@raceiq/backend-core/db/session-queries";
import { cacheDelete, cacheSet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { db } from "@raceiq/db";
import { createExperiment, setSessionHead } from "@raceiq/db/experiment-queries";
import { createExperimentVersion, listExperimentVersions } from "@raceiq/db/experiment-version-queries";
import { experimentActions, experiments, experimentVersions, laps, sessions } from "@raceiq/db/schema";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import * as settingsModule from "@raceiq/runtime-config/settings";
import { TOOL_WIDGET_SCHEMAS } from "@raceiq/shared/integrations/ai/tool-widgets";
import { packet } from "@raceiq/telemetry-core/test-support/telemetry/resolver";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { initServerGameAdapters } from "../../../../src/games/init";
import { tuneChatRoutes } from "../../../../src/routes/tune-chat-routes";
import { lapEvidenceWorkerJob } from "../../../../src/worker-pool/jobs/lap-evidence";

initGameAdapters();
initServerGameAdapters();
beforeAll(() => runWorkerJobsInline([lapEvidenceWorkerJob]));
afterAll(() => runWorkerJobsInline(null));

type ModelStep = { tool: string; args: Record<string, unknown> } | string;

const LAP_METRES = 3000;
const CORNERS = [[500, 700], [1500, 1700]] as const;
const setup = {
  frontWing: 25, rearWing: 30, onThrottle: 55, offThrottle: 65,
  frontCamber: -3, rearCamber: -1.5, frontToe: 0.05, rearToe: 0.1,
  frontSuspension: 5, rearSuspension: 6, frontAntiRollBar: 5, rearAntiRollBar: 6,
  frontRideHeight: 30, rearRideHeight: 45, brakePressure: 90, brakeBias: 55,
  engineBraking: 50, rearLeftTyrePressure: 22.5, rearRightTyrePressure: 22.5,
  frontLeftTyrePressure: 23, frontRightTyrePressure: 23, fuelLoad: 50,
};
const settings = { ...settingsModule.loadSettings(), chatProvider: "openai-compatible", chatModel: "fake", localEndpoint: "http://127.0.0.1:1234/v1" } as const;
const app = new Hono().route("/", tuneChatRoutes);

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A lap at even pace, except for the seconds lost inside each corner. */
function cornerLap(lapNumber: number, lostInCorner: readonly [number, number]) {
  return Array.from({ length: LAP_METRES + 1 }, (_, metre) => {
    const inCorner = CORNERS.some(([start, end]) => metre >= start && metre < end);
    const lost = CORNERS.reduce((total, [start], index) => total + lostInCorner[index]! * Math.min(1, Math.max(0, (metre - start - 50) / 100)), 0);
    const seconds = (metre / LAP_METRES) * 90 + lost;
    return packet("f1-2025", {
      LapNumber: lapNumber, DistanceTraveled: metre, CurrentLap: seconds, TimestampMS: seconds * 1000, PositionX: 0, PositionZ: 0,
      Speed: inCorner ? 40 : 80, VelocityX: 0, VelocityY: 0, VelocityZ: inCorner ? 40 : 80, Steer: inCorner ? 60 : 0,
    });
  });
}

async function recordLap(experimentId: number, experimentVersionId: number, lapNumber: number, lostInCorner: readonly [number, number]) {
  const sessionId = await insertSession("1", "2", "f1-2025");
  await updateSessionRawFile(sessionId, `/virtual/widgets-${sessionId}.bin`, "test");
  const { id } = await db.insert(laps).values({
    sessionId, lapNumber, lapTime: 90 + lostInCorner[0] + lostInCorner[1], isValid: true, rawByteOffset: 12, rawFrameCount: LAP_METRES + 1, experimentId, experimentVersionId,
  }).returning({ id: laps.id }).get();
  cacheSet(id, cornerLap(lapNumber, lostInCorner));
  cleanups.push(async () => {
    cacheDelete(id);
    await db.delete(laps).where(eq(laps.id, id)).run();
    await db.delete(sessions).where(eq(sessions.id, sessionId)).run();
  });
  return id;
}

async function setupExperiment() {
  const id = await createExperiment({ gameId: "f1-2025", name: "chat-widget-payloads", focus: "car" });
  const headVersionId = await createExperimentVersion({ experimentId: id, version: 1, label: "v1", kind: "setup", parentVersionId: null, setupSnapshot: JSON.stringify(setup) });
  await setSessionHead(id, headVersionId);
  cleanups.push(async () => {
    await deleteChatLineage(tuneSessionThreadId(id));
    await db.delete(experimentActions).where(eq(experimentActions.experimentId, id)).run();
    await db.delete(experimentVersions).where(eq(experimentVersions.experimentId, id)).run();
    await db.delete(experiments).where(eq(experiments.id, id)).run();
  });
  return { id, headVersionId };
}

function completion(step: ModelStep) {
  const chunk = (delta: object, finish: string | null) =>
    `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "fake", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  const body = typeof step === "string"
    ? chunk({ role: "assistant", content: step }, null) + chunk({}, "stop")
    : chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call-${step.tool}`, type: "function", function: { name: step.tool, arguments: JSON.stringify(step.args) } }] }, null) + chunk({}, "tool_calls");
  return new Response(`${body}data: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
}

/** Stands in for an OpenAI-compatible model that answers each chat request with the next step. */
function scriptModel(steps: ModelStep[]) {
  const remaining = [...steps];
  const model = spyOn(globalThis, "fetch").mockImplementation((async (_input: RequestInfo | URL, init?: RequestInit) => {
    const { tools, messages } = JSON.parse(String(init?.body)) as { tools?: unknown[]; messages: { role: string }[] };
    const isChat = !!tools?.length || messages.some(({ role }) => role === "tool");
    return completion(isChat ? remaining.shift()! : "Setup chat");
  }) as typeof fetch);
  const loaded = spyOn(settingsModule, "loadSettings").mockReturnValue(settings as never);
  cleanups.push(() => model.mockRestore(), () => loaded.mockRestore());
}

function toolOutputs(stream: string): unknown[] {
  return stream.split("\n").filter((line) => line.startsWith("data: {")).map((line) => JSON.parse(line.slice(6)) as { type: string; output?: unknown })
    .filter((event) => event.type === "tool-output-available").map((event) => event.output);
}

const message = (role: "user" | "assistant", text: string) => ({ id: crypto.randomUUID(), role, parts: [{ type: "text", text }] });

test("a setup chat streams and saves results its cards can draw", async () => {
  const { id, headVersionId } = await setupExperiment();
  const lapA = await recordLap(id, headVersionId, 4, [0.15, 0]);
  const lapB = await recordLap(id, headVersionId, 7, [0, 0.4]);
  const wing = { component: "Front Wing", direction: "increase", magnitude: "small" };
  const proposal = "Lap 4 is quicker in the second corner. Shall I increase the front wing a little?";
  scriptModel([
    { tool: "compare_laps", args: { lapId1: lapA, lapId2: lapB } },
    { tool: "preview_change", args: wing },
    proposal,
    { tool: "apply_changes", args: { driverConfirmed: true, goal: "More front grip", changes: [{ ...wing, reason: "Understeer at entry" }] } },
    "Enter the new wing value in the game.",
  ]);
  const url = `/api/experiments/${id}/chat`;
  const send = async (messages: object[]) => {
    const response = await app.request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages, headVersionId }) });
    expect(response.status).toBe(200);
    const outputs = toolOutputs(await response.text());
    while (getActiveRun(tuneSessionThreadId(id))) await Bun.sleep(5);
    return outputs;
  };

  const question = message("user", "Which lap is quicker, and what should I change?");
  const [comparison, preview] = await send([question]);
  const compared = TOOL_WIDGET_SCHEMAS.compare_laps.parse(comparison);
  expect([compared.lapA.lapNumber, compared.lapB.lapNumber]).toEqual([4, 7]);
  expect(compared.timeDeltaSec).toBeCloseTo(-0.25, 2);
  expect(compared.corners).toHaveLength(2);
  expect(compared.corners[0]!.deltaSeconds).toBeCloseTo(0.15, 2);
  expect(compared.corners[1]!.deltaSeconds).toBeCloseTo(-0.4, 2);
  expect(TOOL_WIDGET_SCHEMAS.preview_change.parse(preview)).toMatchObject({ component: "Front Wing", from: 25, to: 26, min: 0, max: 50, scale: "native" });

  const [applied] = await send([question, message("assistant", proposal), message("user", "yes")]);
  const saved = TOOL_WIDGET_SCHEMAS.apply_changes.parse(applied);
  expect(saved).toMatchObject({ fileWritten: false, applied: [{ component: "Front Wing", from: 25, to: 26 }] });
  expect((await listExperimentVersions(id)).find(({ version }) => version === saved.version)?.label).toBe(saved.label);

  const history = await (await app.request(url)).json() as { messages: { parts: { output?: unknown }[] }[] };
  const reloaded: unknown[] = history.messages.flatMap(({ parts }) => parts.flatMap(({ output }) => output ?? []));
  expect(reloaded).toEqual([comparison, preview, applied]);
});
