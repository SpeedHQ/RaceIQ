import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { eq } from "drizzle-orm";
import { ROOT_DIR } from "@raceiq/runtime-config/paths";
import { iterateSessionFrames } from "@raceiq/capture-formats/session/framing";
import type { WorkerSessionRecorder } from "@raceiq/capture-formats/session/worker-recorder";
import { db } from "@raceiq/db";
import { sessions } from "@raceiq/db/schema";
import { parsePacket, subscribeParserSource, type ParserReplayLocator } from "@raceiq/backend-core/games/packet-dispatch";
import { LiveCaptureSession } from "@raceiq/backend-core/session-capture/live-capture";
import type { DetectorOwnershipTransition, DetectorOwnershipWindow } from "@raceiq/telemetry-core/processor/ordinal-engine";
import { initServerGameAdapters } from "../../../src/games/init";

const root = await mkdtemp(join(tmpdir(), "raceiq-live-transitions-"));
const sessionIds: number[] = [];
afterAll(async () => {
  for (const id of sessionIds) await db.delete(sessions).where(eq(sessions.id, id)).run();
  await rm(root, { recursive: true, force: true });
});

function parserLocator(): ParserReplayLocator {
  initServerGameAdapters();
  const fixture = gunzipSync(readFileSync(join(ROOT_DIR, "packages/test-fixtures/artifacts/sessions/fm-2023-2026-04-09T21-55-03-186Z.bin.gz")));
  const [frame] = iterateSessionFrames(fixture);
  const locators: (ParserReplayLocator | null)[] = [];
  const unsubscribe = subscribeParserSource((input) => { locators.push(input.locator); });
  try { parsePacket(frame!, 100); }
  finally { unsubscribe(); }
  return locators[0]!;
}

/** A live capture whose worker is replaced by a list of the controls it would receive. */
async function startCapture() {
  const path = join(root, `${crypto.randomUUID()}.bin`);
  await writeFile(path, Buffer.alloc(64));
  const session = await db.insert(sessions).values({ carId: "test-car", trackId: "test-track", gameId: "fm-2023", rawFile: path })
    .returning({ id: sessions.id }).get();
  sessionIds.push(session.id);
  const controls: { type: string; payload: Record<string, unknown> }[] = [];
  let receive: (message: unknown) => void = () => {};
  const recorder = {
    path,
    recordCount: 0,
    getCurrentByteOffset: () => 0,
    worker: { on: (_event: string, listener: (message: unknown) => void) => { receive = listener; }, off() {} },
    onDurableAcknowledgement: () => () => {},
    onFailure: () => () => {},
    postOrderedControl: (type: string, payload: Record<string, unknown>) => {
      controls.push({ type, payload });
      if (type === "close-live") receive({ type: "live-sealed" });
    },
  } as unknown as WorkerSessionRecorder;
  const errors: unknown[] = [];
  const started = Promise.withResolvers<void>();
  const capture = new LiveCaptureSession(session.id, "fm-2023", recorder, (event) => {
    if (event.type === "recording-started") started.resolve();
    if (event.type === "recording-failed") {
      errors.push(event.error);
      started.reject(new Error(String(event.error)));
    }
  });
  await started.promise;
  controls.length = 0;
  return { capture, controls, errors, sessionId: session.id };
}

function transition(kind: DetectorOwnershipTransition["kind"], startOffset: number, options: Partial<DetectorOwnershipWindow> = {}): DetectorOwnershipTransition {
  const window: DetectorOwnershipWindow = {
    revision: 1, lapNumber: 1, startOffset, startOrdinal: 0, frameCount: 1,
    status: "provisional", trailingContextFrameCount: 0, bounded: true, ...options,
  };
  return { revision: 1, kind, window, state: { revision: 1, watermarkOffset: null, nextWindowStartOffset: null, windows: [] } };
}

test("ownership transitions reach the worker in order, from preparation to the bound lap", async () => {
  const { capture, controls, errors, sessionId } = await startCapture();
  const candidate = (offset: number) => `${capture.identity.captureEpoch}:${offset}`;
  try {
    capture.processTransitions([
      transition("candidate-start", 100, { holdForResolution: true }),
      transition("candidate-start", 100),
      transition("window-start", 100),
      transition("candidate-start", 200, { lapNumber: 2 }),
      transition("window-abandoned", 200, { lapNumber: 2 }),
      transition("window-start", 300, { lapNumber: 2 }),
      transition("window-finalized", 300, { lapNumber: 2, frameCount: 0 }),
      transition("window-finalized", 100, { frameCount: 3, trailingContextFrameCount: 1 }),
    ], parserLocator(), 400);
    capture.bindLap({ sessionId, lapId: 9, lapNumber: 1, startByteOffset: 100, frameCount: 3 });

    expect(errors).toEqual([]);
    expect(capture.isLapReady(9)).toBe(false);
    expect(controls.map(({ type, payload }) => [type, payload.candidateId, payload.preparationOnly])).toEqual([
      ["candidate-start", candidate(100), true],
      ["candidate-promote", candidate(100), undefined],
      ["candidate-start", candidate(200), true],
      ["candidate-discard", candidate(200), undefined],
      ["candidate-start", candidate(300), false],
      ["ownership-finalized", candidate(100), undefined],
      ["lap-binding", candidate(100), undefined],
    ]);
    expect(controls[5]!.payload).toMatchObject({
      ownershipSourceByteEnd: 400,
      window: { lapNumber: 1, startByteOffset: 100, frameCount: 3, trailingContextFrameCount: 1 },
    });
  } finally { capture.dispose(); }
});

test("a new candidate replaces an unresolved one, whose window then has no initialization", async () => {
  const { capture, controls, errors } = await startCapture();
  try {
    capture.processTransitions([
      transition("candidate-start", 100),
      transition("candidate-start", 200),
      transition("window-finalized", 100),
      transition("window-start", 300),
    ], parserLocator(), 400);
    expect(controls.map(({ type }) => type)).toEqual(["candidate-start", "candidate-start"]);
    expect(errors).toEqual(["Authoritative window has no prepared initialization at 100"]);
    expect(capture.hasFailed).toBe(true);
  } finally { capture.dispose(); }
});

test("a lap deleted before its window ends is not bound", async () => {
  const { capture, controls, errors, sessionId } = await startCapture();
  try {
    capture.processTransitions([transition("window-start", 100)], parserLocator(), 200);
    capture.bindLap({ sessionId, lapId: 9, lapNumber: 1, startByteOffset: 100, frameCount: 3 });
    capture.invalidateLap(9);
    capture.processTransitions([transition("window-finalized", 100, { frameCount: 3 })], null, 400);
    expect(controls.map(({ type }) => type)).toEqual(["candidate-start", "ownership-finalized"]);
    expect(errors).toEqual([]);
  } finally { capture.dispose(); }
});

test("a capture without records seals after the worker confirms", async () => {
  const { capture, controls, errors } = await startCapture();
  try {
    await capture.close();
    expect(controls.map(({ type }) => type)).toEqual(["watermark", "close-live"]);
    expect(capture.isSealed).toBe(false);
    await capture.sealMetadata();
    expect(capture.isSealed).toBe(true);
    expect(errors).toEqual([]);
  } finally { capture.dispose(); }
});
