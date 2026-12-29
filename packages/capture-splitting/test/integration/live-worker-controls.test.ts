import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MessageChannel } from "node:worker_threads";
import { registerLiveSplitterWorker } from "../../src/live-worker";

type Message = Record<string, unknown>;

/** Run a live splitter against a real archive and collect its messages, without the timed progress reports. */
async function startWorker(checkpoint: Uint8Array | null = new Uint8Array()) {
  const root = await mkdtemp(join(tmpdir(), "raceiq-live-controls-"));
  const captureEpoch = randomUUID();
  const { port1, port2 } = new MessageChannel();
  const messages: Message[] = [];
  const started = Promise.withResolvers<void>();
  const failed = Promise.withResolvers<unknown>();
  const sealed = Promise.withResolvers<void>();
  const sourceClosed = Promise.withResolvers<void>();
  const send = (message: Message) => port2.postMessage({ captureEpoch, ...message });
  let generation = 0;
  port2.on("message", (message: Message) => {
    if (message.type === "live-worker-progress") return;
    messages.push(message);
    if (message.type === "live-started") started.resolve();
    if (message.type === "live-failed") { failed.resolve(message.message); sealed.reject(new Error(String(message.message))); }
    if (message.type === "live-sealed") sealed.resolve();
    if (message.type === "member-ready") {
      send({ type: "commit-result", candidateId: message.candidateId, accepted: true, generation: ++generation });
    }
  });
  void sealed.promise.catch(() => undefined);
  const stop = registerLiveSplitterWorker(port1, {
    gameId: "fm-2023",
    candidateStart: () => checkpoint,
    promoteCandidate: () => undefined,
    discardCandidate: () => undefined,
    replayEvidence: () => ({ sourceFrameCount: 2, parsedFrameCount: 2, nullFrameCount: 0, orderedTelemetryDigest: "live-controls" }),
    replayParser: async () => undefined,
    closeSourceReader: async () => { sourceClosed.resolve(); },
  });
  const startMessage = {
    type: "start-live", attempt: "attempt-1", sessionId: 1, sourcePath: join(root, "source.bin"), archivePath: join(root, "capture.bin.gz"),
    maxQueuedBytes: 1024 * 1024, maxUnresolvedBytes: 1024 * 1024,
  };
  send(startMessage);
  await started.promise;
  return {
    messages, send, startMessage, failed: failed.promise, sealed: sealed.promise,
    async dispose() {
      stop();
      await sourceClosed.promise;
      port1.close();
      port2.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

const candidateStart = (sequence: number, candidateId: string, lapNumber: number, startByteOffset: number): Message => ({
  type: "candidate-start", sequence, candidateId, lapNumber, startByteOffset, preparationOnly: true,
  parserPlan: { gameId: "fm-2023", sequence: 0, anchorSequence: 0, anchorPayload: new Uint8Array(), precedingRecords: [] },
});

test("live controls publish a promoted lap before the frames after it and acknowledge each control in order", async () => {
  const worker = await startWorker();
  try {
    worker.send(candidateStart(1, "first", 4, 0));
    worker.send({ type: "candidate-promote", sequence: 2, candidateId: "first", lapNumber: 5 });
    for (let index = 0; index < 3; index++) {
      const offset = index * 16;
      worker.send({
        type: "source", sequence: 3 + index, kind: "frame", offset, endOffset: offset + 16,
        sourceOffset: offset, sourceEndOffset: offset + 16, bytes: Uint8Array.of(index + 1), frameTimeMs: index * 10,
      });
    }
    worker.send(candidateStart(6, "unused", 9, 16));
    worker.send({ type: "candidate-discard", sequence: 7, candidateId: "unused" });
    worker.send({ type: "lap-binding", sequence: 8, candidateId: "first", lapId: "lap-a", ownershipJournalSequence: 11, ownershipSourceByteEnd: 48 });
    worker.send({
      type: "ownership-finalized", sequence: 9, candidateId: "first", revision: 3, ownershipJournalSequence: 11, ownershipSourceByteEnd: 48,
      window: { lapId: "lap-a", lapNumber: 5, startByteOffset: 0, frameCount: 2 },
    });
    worker.send({ type: "close-live", sequence: 10, sourceByteOffset: 48 });
    await worker.sealed;

    expect(worker.messages.map(({ type, sequence, candidateId }) => [type, sequence ?? candidateId])).toEqual([
      ["live-started", undefined],
      ["live-control-applied", 1],
      ["live-control-applied", 2],
      ["live-control-applied", 6],
      ["candidate-discarded", "unused"],
      ["live-control-applied", 7],
      ["live-control-applied", 8],
      ["live-control-applied", 9],
      ["member-ready", "first"],
      ["candidate-discarded", "first"],
      ["member-ready", "aux-2"],
      ["live-control-applied", 10],
      ["live-sealed", undefined],
    ]);
    const [lap, auxiliary] = worker.messages.filter(({ type }) => type === "member-ready");
    expect(lap).toMatchObject({
      attempt: "attempt-1", ownershipRevision: 3, ownershipJournalSequence: 11, ownershipSourceByteEnd: 48, parserReplayVerified: true,
      member: { entryName: "000001-lap-5.bin", kind: "lap", lapId: "lap-a", lapNumber: 5, ownedFrameCount: 2, recordCount: 2, firstTimestamp: 0, lastTimestamp: 10, generation: 1 },
    });
    expect(auxiliary).toMatchObject({
      ownershipRevision: 3, parserReplayVerified: false,
      member: { entryName: "000002-aux.bin", kind: "auxiliary", recordCount: 1, firstOrdinal: 2, firstTimestamp: 20, generation: 2 },
    });
    expect(auxiliary).not.toHaveProperty("ownershipJournalSequence");
    expect(worker.messages.at(-1)).toMatchObject({ generation: 2 });
  } finally { await worker.dispose(); }
});

const invalidControls: [string, Message, string][] = [
  ["a commit result nobody asked for", { type: "commit-result", candidateId: "nobody", accepted: true, generation: 1 }, "Unexpected live commit result: nobody"],
  ["a commit result of another capture", { type: "commit-result", captureEpoch: "other", candidateId: "nobody", accepted: true, generation: 1 }, "Live commit result belongs to another capture epoch"],
  ["a control of another capture", { type: "watermark", captureEpoch: "other", sequence: 1, sourceByteOffset: 0 }, "Live splitter is not started for capture epoch"],
  ["the promotion of an unknown candidate", { type: "candidate-promote", sequence: 1, candidateId: "missing", lapNumber: 1 }, "Candidate promotion references unknown preparation candidate missing"],
];
for (const [name, message, failure] of invalidControls) {
  test(`${name} stops the live splitter`, async () => {
    const worker = await startWorker();
    try {
      worker.send(message);
      expect(await worker.failed).toBe(failure);
    } finally { await worker.dispose(); }
  });
}

test("a second start stops the live splitter", async () => {
  const worker = await startWorker();
  try {
    worker.send(worker.startMessage);
    expect(await worker.failed).toBe("Live splitter already started");
  } finally { await worker.dispose(); }
});

test("a candidate without parser state stops the live splitter", async () => {
  const worker = await startWorker(null);
  try {
    worker.send(candidateStart(1, "first", 1, 0));
    expect(await worker.failed).toBe("Parser initialization unavailable for candidate first");
  } finally { await worker.dispose(); }
});
