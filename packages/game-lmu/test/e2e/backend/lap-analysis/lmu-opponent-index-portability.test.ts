import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { encodeFrameLength, encodeMetaFrame, encodeSparseCaptureFormatFrame, iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { partitionLMUSourceFrame } from "@raceiq/capture-formats/lmu/partition";
import { buildLmuOpponentIndex, describeLmuOpponentSource, readLmuOpponentIndex } from "@raceiq/backend-core/lap-analysis/lmu-opponent-index";
import { getLmuOpponentIndexStatus } from "@raceiq/backend-core/session-capture/lmu-opponent-index-runtime";
import type { SessionCaptureSource } from "@raceiq/backend-core/session-capture/source-loader";
import { makeLmuOpponentCapture } from "@raceiq/game-lmu/test-support/opponents";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function makeCaptureDirectory(): string {
  const root = mkdtempSync(join(tmpdir(), "raceiq-lmu-index-portable-"));
  directories.push(root);
  const native = [...iterateSessionCaptureRecords(gunzipSync(makeLmuOpponentCapture()), 0, { strict: true })]
    .find((record) => record.kind === "frame");
  if (!native || native.kind !== "frame") throw new Error("LMU fixture has no native frame");
  const partition = partitionLMUSourceFrame(native.frame);
  if (!partition?.companion) throw new Error("LMU fixture has no opponent companion");
  const header = Buffer.concat([encodeMetaFrame(), encodeSparseCaptureFormatFrame()]);
  const primary = Buffer.concat([header, encodeFrameLength(partition.primary.length, native.frameTimeMs), partition.primary]);
  const companion = Buffer.concat([header, encodeFrameLength(partition.companion.length, native.frameTimeMs), partition.companion]);
  const sourceByteLength = 12 + encodeFrameLength(native.frame.length, native.frameTimeMs).length + native.frame.length;
  const manifest = {
    version: 3, gameId: "lmu", sourceRevision: "portable-fixture", sourceByteLength, sourceRecordCount: 1,
    sourceCoordinates: "native-wire-v1", opponentRetention: "retained",
    opponentCompanion: {
      file: "opponents.bin", codecVersion: 1, byteLength: companion.length,
      sha256: createHash("sha256").update(companion).digest("hex"), frameKeyStart: null, frameKeyEnd: null,
      committedPrefix: { byteLength: companion.length, recordCount: 1 },
    },
    chunks: [{
      id: "player-lap", kind: "lap", lapId: "7", lapNumber: 1, path: "player.bin", byteLength: primary.length,
      firstOrdinal: 0, recordCount: 1, sourceStart: 0, sourceEnd: 1, sourceByteStart: 12, sourceByteEnd: sourceByteLength,
      sourceRecordByteOffset: header.length, ownedFrameByteOffset: header.length, ownedFrameCount: 1,
    }],
  };
  const directory = join(root, "a", "sessions", "lmu", "own", "session");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "capture-manifest.json"), JSON.stringify(manifest));
  writeFileSync(join(directory, "player.bin"), primary);
  writeFileSync(join(directory, "opponents.bin"), companion);
  return root;
}

function sourceFor(manifestPath: string): SessionCaptureSource {
  return { rawFile: manifestPath, source: null, gameId: "lmu", carId: "fixture", trackId: "fixture", captureFormatVersion: 3 };
}

/** Builds and publishes an index next to the manifest, then records ready state as the runtime does. */
async function buildReadyIndex(manifestPath: string): Promise<string> {
  const source = sourceFor(manifestPath);
  const identity = await describeLmuOpponentSource(source);
  const indexRoot = `${manifestPath}.opponent-index`;
  const result = await buildLmuOpponentIndex({
    source, ...identity, playerLapFacts: [], indexRoot,
    admission: async () => true,
    publish: async (staged) => { await rename(staged.stagingDirectory, staged.publicationDirectory); return true; },
  });
  expect(result.published).toBe(true);
  writeFileSync(join(indexRoot, "state.json"), JSON.stringify({
    version: 2, indexState: "ready", sourceRevision: identity.sourceRevision,
    sourceDependencies: identity.sourceDependencies,
    publicationPath: `${basename(dirname(result.publicationPath!))}/index.json`, error: null,
  }));
  return result.publicationPath!;
}

describe("LMU opponent index portability", () => {
  test("index built in one directory stays valid after the capture is copied elsewhere, and dies when content changes", async () => {
    const root = makeCaptureDirectory();
    const manifestA = join(root, "a", "sessions", "lmu", "own", "session", "capture-manifest.json");
    await buildReadyIndex(manifestA);
    const statusA = await getLmuOpponentIndexStatus(sourceFor(manifestA));
    expect(statusA.indexState).toBe("ready");

    // cpSync writes new files: different absolute path, inodes, and mtimes.
    cpSync(join(root, "a"), join(root, "b"), { recursive: true });
    const manifestB = join(root, "b", "sessions", "lmu", "own", "session", "capture-manifest.json");
    const statusB = await getLmuOpponentIndexStatus(sourceFor(manifestB));
    expect(statusB.indexState).toBe("ready");
    expect(statusB.publicationPath!.startsWith(join(root, "b"))).toBe(true);
    expect(statusB.sourceDependencies.map(({ role, path, size, sha256 }) => ({ role, path, size, sha256 })))
      .toEqual(statusA.sourceDependencies.map(({ role, path, size, sha256 }) => ({ role, path, size, sha256 })));
    const identityB = await describeLmuOpponentSource(sourceFor(manifestB));
    const index = await readLmuOpponentIndex(statusB.publicationPath!, identityB);
    expect(index.manifest.sourceRevision).toBe(identityB.sourceRevision);

    // A same-size rewrite of the manifest (a replaced capture) invalidates the index.
    const manifestText = readFileSync(manifestB, "utf8");
    writeFileSync(manifestB, manifestText.replace("portable-fixture", "portable-fixtur3"));
    expect((await getLmuOpponentIndexStatus(sourceFor(manifestB))).indexState).not.toBe("ready");
    writeFileSync(manifestB, manifestText);
    expect((await getLmuOpponentIndexStatus(sourceFor(manifestB))).indexState).toBe("ready");

    // A chunk whose length changed no longer matches the index.
    const chunkPath = join(root, "b", "sessions", "lmu", "own", "session", "player.bin");
    writeFileSync(chunkPath, Buffer.concat([readFileSync(chunkPath), Buffer.from([0])]));
    const changed = await getLmuOpponentIndexStatus(sourceFor(manifestB));
    expect(changed.indexState).not.toBe("ready");
    await expect(readLmuOpponentIndex(statusB.publicationPath!, identityB)).rejects.toMatchObject({ code: "SOURCE_CHANGED" });
    // The untouched original still reads ready.
    expect((await getLmuOpponentIndexStatus(sourceFor(manifestA))).indexState).toBe("ready");
  }, 60_000);

  test("old-format durable state is treated as absent instead of failing", async () => {
    const root = makeCaptureDirectory();
    const manifestPath = join(root, "a", "sessions", "lmu", "own", "session", "capture-manifest.json");
    const publicationPath = await buildReadyIndex(manifestPath);
    const identity = await describeLmuOpponentSource(sourceFor(manifestPath));
    const legacyDependencies = identity.sourceDependencies.map((dependency) => ({
      role: dependency.role, path: join(dirname(manifestPath), dependency.path), dev: dependency.dev, ino: dependency.ino,
      size: dependency.size, mtimeMs: dependency.mtimeMs, ctimeMs: dependency.ctimeMs,
    }));
    writeFileSync(join(`${manifestPath}.opponent-index`, "state.json"), JSON.stringify({
      version: 1, indexState: "ready", sourceRevision: identity.sourceRevision,
      sourceDependencies: legacyDependencies, publicationPath, error: null,
    }));
    const status = await getLmuOpponentIndexStatus(sourceFor(manifestPath));
    expect(status.indexState).toBe("queued");
    expect(status.publicationPath).toBeNull();
  }, 60_000);
});
