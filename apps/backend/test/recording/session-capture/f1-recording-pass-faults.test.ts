import { afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createClient } from "@libsql/client/sqlite3";
import { client, DB_PATH, flushDatabaseToDisk, readClient } from "@raceiq/db";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { isCompactRecording } from "@raceiq/backend-core/session-capture/recording-pass";
import type { ReplacedRecording } from "@raceiq/backend-core/session-capture/recording-owner";
import { removeReplacedRecordingFiles } from "@raceiq/backend-core/session-capture/replaced-files";
import { reprocessSession } from "@raceiq/backend-core/session-capture/reprocess";
import { isSessionActive, registerActiveSessionQuery } from "@raceiq/backend-core/session-capture/session-activity";
import { cleanupOrphanSessionFiles } from "@raceiq/backend-core/session-capture/cleanup";
import { runSessionDownsampleNow } from "@raceiq/backend-core/session-capture/session-downsample";
import { clearCaptureManifestCache, iterateSessionCaptureRecordsFromSource } from "@raceiq/backend-core/session-capture/source-loader";
import { enableParserInstrumentation, getParserInstrumentation, resetParserInstrumentation } from "@raceiq/backend-core/session-capture/test-instrumentation";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { backfillLapConditions, backfillSessionStrategies, lapConditionsVersion, registerRaceStrategyFeature } from "@raceiq/race-strategy-core/server";
import { TELEMETRY_PARSER_VERSIONS } from "@raceiq/shared/telemetry/resolver/versions";
import { initServerGameAdapters } from "../../../src/games/init";
import { addArrivalTimes, derivedRows, importF1Sessions, readableContent, runPass, storedSession } from "../../support/session-capture/f1-recording";

initGameAdapters();
initServerGameAdapters();
registerRaceStrategyFeature();
registerDriverProfileLapNotifier(() => {});

const REPOSITORY = resolve(import.meta.dir, "../../../../..");
const KILLED_PASS = "apps/backend/test/support/session-capture/killed-f1-pass.ts";
const NOTHING_TO_DO = { compact: 0, kept: 0, failed: 0, missing: 0, postponed: 0 };
const created = new Set<number>();
let recordingActive = false;

afterEach(async () => {
  recordingActive = false;
  enableParserInstrumentation(false);
  for (const id of created) await deleteSession(id);
  created.clear();
});

async function importSessions(count: 1 | 2): Promise<number[]> {
  const ids = await importF1Sessions(count);
  for (const id of ids) created.add(id);
  return ids;
}

/** Folders with recordings of a session next to its first file. */
async function recordingEntries(rawFile: string): Promise<string[]> {
  const root = rawFile.endsWith(".json") ? dirname(dirname(rawFile)) : dirname(rawFile);
  return (await readdir(root)).sort();
}

/** Runs the pass and returns the files that are ready to be deleted, without deleting them. */
async function passKeepingReplacedFiles(): Promise<ReplacedRecording> {
  let replaced: ReplacedRecording | undefined;
  await runPass({ removeFiles: (recording) => { replaced = recording; } });
  return replaced!;
}

async function killPassAt(step: string, rebuiltSession?: number): Promise<void> {
  const child = Bun.spawn([process.execPath, KILLED_PASS, step, ...(rebuiltSession ? [String(rebuiltSession)] : [])], { cwd: REPOSITORY, env: { ...process.env }, stdout: "pipe", stderr: "inherit" });
  const output = await new Response(child.stdout).text();
  await child.exited;
  expect(output).toEndWith(`reached ${step}`);
}

/** True while the dashboard leaves the recording of a session alone because its files are being switched. */
async function waitingForDashboard(id: number): Promise<boolean> {
  const { rows } = await client.execute({ sql: "SELECT capture_ready FROM dashboard_summary_state WHERE session_id=?", args: [id] });
  expect(rows).toHaveLength(1);
  return Number(rows[0]!.capture_ready) === 0;
}

/** The recording of a session as a computer would find it after a power cut: only synced database pages survive. */
async function recordingAfterPowerCut(id: number): Promise<string> {
  // Next to the test database, whose folder is removed when the process ends and Windows has let go of it.
  const path = `${DB_PATH}.power-cut-${id}`;
  await copyFile(DB_PATH, path);
  const survived = createClient({ url: `file:${path}` });
  const { rows } = await survived.execute({ sql: "SELECT raw_file FROM sessions WHERE id=?", args: [id] });
  survived.close();
  return String(rows[0]?.raw_file);
}

test("a session stays readable when the app is killed at any step, and the next start finishes the work", async () => {
  const [first, second] = await importSessions(2);
  const before = new Map([[first!, await readableContent(first!)], [second!, await readableContent(second!)]]);
  const original = (await storedSession(first!)).rawFile!;
  for (const step of ["reading", "written", "verified", "renamed", "publishing"]) {
    await killPassAt(step);
    expect((await storedSession(first!)).rawFile).toBe(original);
    expect(Bun.deepEquals(await readableContent(first!), before.get(first!))).toBeTrue();
  }
  await killPassAt("committed");
  expect(await isCompactRecording(await storedSession(first!))).toBeTrue();
  expect(Bun.deepEquals(await readableContent(first!), before.get(first!))).toBeTrue();
  expect(await waitingForDashboard(first!)).toBeTrue();
  await killPassAt("published");
  expect(await waitingForDashboard(first!)).toBeFalse();
  expect(await isCompactRecording(await storedSession(second!))).toBeTrue();
  expect(Bun.deepEquals(await readableContent(second!), before.get(second!))).toBeTrue();
}, 120_000);

test("lap files that are cut again after a reprocess survive a kill at any step", async () => {
  const [id] = await importSessions(1);
  await runPass();
  const before = await readableContent(id!);
  const forgetLapFiles = () => client.execute({ sql: "UPDATE laps SET capture_chunk_id=NULL WHERE session_id=?", args: [id!] });
  for (const step of ["reading", "written", "verified", "renamed", "publishing"]) {
    await forgetLapFiles();
    const { rawFile } = await storedSession(id!);
    await killPassAt(step, id!);
    await cleanupOrphanSessionFiles();
    expect((await storedSession(id!)).rawFile).toBe(rawFile);
    expect(await runPass()).toEqual({ ...NOTHING_TO_DO, compact: 1 });
    expect(Bun.deepEquals(await readableContent(id!), before)).toBeTrue();
  }
  for (const step of ["committed", "published"]) {
    await forgetLapFiles();
    await killPassAt(step, id!);
    await cleanupOrphanSessionFiles();
    expect(await isCompactRecording(await storedSession(id!))).toBeTrue();
    expect(Bun.deepEquals(await readableContent(id!), before)).toBeTrue();
  }
}, 120_000);

test.each(["saved", "refused"])("a session stays readable when the reply to its commit is lost and the commit was %s", async (commit) => {
  const [id] = await importSessions(1);
  const before = await readableContent(id!);
  const { rawFile } = await storedSession(id!);
  const transaction = client.transaction;
  client.transaction = (async (...args: Parameters<typeof transaction>) => {
    const tx = await transaction.apply(client, args);
    const send = tx.commit.bind(tx);
    tx.commit = async () => {
      if (commit === "saved") await send();
      throw new Error("The reply was lost");
    };
    return tx;
  }) as typeof transaction;
  try {
    expect(await runPass()).toEqual({ ...NOTHING_TO_DO, postponed: 1 });
  } finally {
    client.transaction = transaction;
  }
  expect(await isCompactRecording(await storedSession(id!))).toBe(commit === "saved");
  expect(Bun.deepEquals(await readableContent(id!), before)).toBeTrue();
  await runPass();
  await cleanupOrphanSessionFiles();
  expect(existsSync(rawFile!)).toBeFalse();
  expect(Bun.deepEquals(await readableContent(id!), before)).toBeTrue();
  expect((await recordingEntries(rawFile!)).filter((name) => name.startsWith("20"))).toEqual([basename(dirname((await storedSession(id!)).rawFile!))]);
}, 60_000);

/** Ways the new recording of a session can be incomplete while the old one is still there. */
const INCOMPLETE: Record<string, (directory: string) => Promise<() => Promise<void>>> = {
  "is still in its temporary folder after a power cut": async (directory) => {
    await rename(directory, `${directory}.staging`);
    return () => rename(`${directory}.staging`, directory);
  },
  "lacks a lap file": async (directory) => {
    const file = join(directory, (await readdir(directory)).find((name) => name.endsWith(".bin"))!);
    await rename(file, `${file}.away`);
    return () => rename(`${file}.away`, file);
  },
  "has a lap file that is too short": async (directory) => {
    const file = join(directory, (await readdir(directory)).find((name) => name.endsWith(".bin"))!);
    const bytes = await readFile(file);
    await truncate(file, bytes.length - 100);
    return () => writeFile(file, bytes);
  },
};

test.each(Object.keys(INCOMPLETE))("the old recording stays while the new one %s", async (state) => {
  const [id] = await importSessions(1);
  const before = await readableContent(id!);
  const replaced = await passKeepingReplacedFiles();
  const [original] = replaced.files;
  const repair = await INCOMPLETE[state]!(dirname((await storedSession(id!)).rawFile!));
  clearCaptureManifestCache();
  const entries = await recordingEntries(original!);
  expect(await removeReplacedRecordingFiles(replaced)).toEqual([...replaced.files]);
  await cleanupOrphanSessionFiles();
  expect(await recordingEntries(original!)).toEqual(entries);
  expect(existsSync(original!)).toBeTrue();
  await repair();
  clearCaptureManifestCache();
  expect(Bun.deepEquals(await readableContent(id!), before)).toBeTrue();
  await cleanupOrphanSessionFiles();
  expect(existsSync(original!)).toBeFalse();
}, 60_000);

test.if(process.platform === "win32")("a recording is not deleted when a session names it in other letter case", async () => {
  const [id] = await importSessions(1);
  const { rawFile } = await storedSession(id!);
  const otherCase = join(dirname(rawFile!), basename(rawFile!).toUpperCase());
  await client.execute({ sql: "UPDATE sessions SET raw_file=? WHERE id=?", args: [otherCase, id!] });
  await client.execute({ sql: "DELETE FROM session_capture_split_jobs WHERE session_id=?", args: [id!] });
  expect(await removeReplacedRecordingFiles({ sessionId: id!, files: [rawFile!] })).toEqual([]);
  await cleanupOrphanSessionFiles();
  expect(existsSync(rawFile!)).toBeTrue();
}, 60_000);

test("a recording outside the app's folders is converted but not deleted", async () => {
  const [id] = await importSessions(1);
  const { rawFile } = await storedSession(id!);
  const directory = await mkdtemp(join(tmpdir(), "raceiq-own-recording-"));
  const outside = join(directory, "mine.bin");
  await rename(rawFile!, outside);
  await client.execute({ sql: "UPDATE sessions SET raw_file=? WHERE id=?", args: [outside, id!] });
  try {
    expect(await runPass()).toEqual({ ...NOTHING_TO_DO, compact: 1 });
    expect(existsSync(outside)).toBeTrue();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);

test("the regular cleanup clears what a killed pass left behind", async () => {
  const [id] = await importSessions(1);
  const { rawFile } = await storedSession(id!);
  const untouched = await recordingEntries(rawFile!);
  await killPassAt("reading");
  await killPassAt("verified");
  await killPassAt("renamed");
  expect(await runPass()).toEqual({ ...NOTHING_TO_DO, compact: 1 });
  await cleanupOrphanSessionFiles();
  const converted = await storedSession(id!);
  const left = (await recordingEntries(converted.rawFile!)).filter((name) => !untouched.includes(name));
  expect(left.map((name) => join(dirname(dirname(converted.rawFile!)), name))).toEqual([dirname(converted.rawFile!)]);
}, 60_000);

test("a recording that starts stops the pass within one step, and it continues afterwards", async () => {
  registerActiveSessionQuery(() => recordingActive);
  expect(isSessionActive()).toBeFalse();
  const [id] = await importSessions(1);
  const before = await storedSession(id!);
  const bytes = await readFile(before.rawFile!);
  const steps: string[] = [];
  const options = { onStep: async (step: string) => {
    steps.push(step);
    if (step !== "reading") return;
    recordingActive = true;
    await Bun.sleep(100);
  } };
  expect(await runPass(options)).toEqual({ ...NOTHING_TO_DO, postponed: 1 });
  expect(steps).toEqual(["reading"]);
  expect(await runPass()).toEqual({ ...NOTHING_TO_DO, postponed: 1 });
  expect(await storedSession(id!)).toEqual(before);
  expect((await readFile(before.rawFile!)).equals(bytes)).toBeTrue();
  recordingActive = false;
  expect(await runPass()).toEqual({ ...NOTHING_TO_DO, compact: 1 });
}, 60_000);

test("a full disk leaves the session as it was and is tried again", async () => {
  const [id] = await importSessions(1);
  const before = await storedSession(id!);
  const entries = await recordingEntries(before.rawFile!);
  const rows = await derivedRows(id!);
  for (const full of ["reading", "written", "verified", "renamed", "publishing"]) {
    const onStep = (step: string) => { if (step === full) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" }); };
    expect(await runPass({ onStep })).toEqual({ ...NOTHING_TO_DO, postponed: 1 });
    expect(await storedSession(id!)).toEqual(before);
    expect(await derivedRows(id!)).toEqual(rows);
    expect(await recordingEntries(before.rawFile!)).toEqual(entries);
  }
  expect(await runPass()).toEqual({ ...NOTHING_TO_DO, compact: 1 });
}, 60_000);

test("a recording that something still reads is deleted only after that reader closes it", async () => {
  const [id] = await importSessions(1);
  const original = (await storedSession(id!)).rawFile!;
  const reader = iterateSessionCaptureRecordsFromSource({ rawFile: original, source: null, captureFormatVersion: 1, gameId: "f1-2025", carId: "", trackId: "" });
  await reader.next();
  const replaced = await passKeepingReplacedFiles();
  expect(await removeReplacedRecordingFiles(replaced)).toContain(resolve(original));
  expect(existsSync(original)).toBeTrue();
  await reader.return(undefined);
  expect(await removeReplacedRecordingFiles(replaced)).toEqual([]);
  expect(existsSync(original)).toBeFalse();
}, 60_000);

test.each(["pass", "cleanup"])("a power cut right after the %s deletes the old recording leaves a session that opens", async (deletedBy) => {
  const [id] = await importSessions(1);
  const original = (await storedSession(id!)).rawFile!;
  await flushDatabaseToDisk();
  await runPass(deletedBy === "pass" ? {} : { removeFiles: () => {} });
  if (deletedBy === "cleanup") await cleanupOrphanSessionFiles();
  expect(existsSync(original)).toBeFalse();
  expect(existsSync(await recordingAfterPowerCut(id!))).toBeTrue();
}, 60_000);

test("the old recording stays until the database could be saved to disk", async () => {
  const [id] = await importSessions(1);
  const original = (await storedSession(id!)).rawFile!;
  const reading = await readClient.transaction("read");
  await reading.execute("SELECT COUNT(*) FROM sessions");
  const replaced = await passKeepingReplacedFiles();
  expect(await removeReplacedRecordingFiles(replaced)).toContain(resolve(original));
  await cleanupOrphanSessionFiles();
  expect(existsSync(original)).toBeTrue();
  await reading.rollback();
  expect(await removeReplacedRecordingFiles(replaced)).toEqual([]);
  expect(existsSync(original)).toBeFalse();
}, 60_000);

test("lap files stay when another session uses them through a manifest that cannot be read", async () => {
  const [id] = await importSessions(1);
  await runPass();
  const { rawFile } = await storedSession(id!);
  const directory = dirname(rawFile!);
  const lapFiles = (await readdir(directory)).filter((name) => name.endsWith(".bin")).map((name) => join(directory, name));
  const other = Number((await client.execute({ sql: `INSERT INTO sessions(car_id, track_id, game_id, raw_file, capture_manifest_file, capture_layout_version)
    SELECT car_id, track_id, game_id, raw_file, capture_manifest_file, 1 FROM sessions WHERE id=? RETURNING id`, args: [id!] })).rows[0]!.id);
  created.add(other);
  await client.execute({ sql: "UPDATE sessions SET raw_file=NULL, capture_manifest_file=NULL, capture_layout_version=NULL WHERE id=?", args: [id!] });
  const manifest = await readFile(rawFile!);
  await writeFile(rawFile!, "{");
  clearCaptureManifestCache();
  expect(await removeReplacedRecordingFiles({ sessionId: id!, files: lapFiles })).toEqual(lapFiles);
  expect(lapFiles.every((path) => existsSync(path))).toBeTrue();
  await writeFile(rawFile!, manifest);
}, 60_000);

test.each(["manifest", "lap file"])("a converted session with a damaged %s is read again only after the file changes", async (part) => {
  const [id] = await importSessions(1);
  await runPass();
  const { rawFile } = await storedSession(id!);
  const damaged = part === "manifest" ? rawFile! : join(dirname(rawFile!), (await readdir(dirname(rawFile!))).find((name) => name.endsWith(".bin"))!);
  const bytes = await readFile(damaged);
  if (part === "manifest") await writeFile(damaged, "{");
  else await rm(damaged);
  clearCaptureManifestCache();
  expect(await runPass()).toEqual({ ...NOTHING_TO_DO, failed: 1 });
  expect(await runPass()).toEqual(NOTHING_TO_DO);
  await writeFile(damaged, bytes);
  clearCaptureManifestCache();
  expect(await runPass()).toEqual({ ...NOTHING_TO_DO, compact: 1 });
}, 60_000);

test("the old recording stays when the new manifest does not lead to the same packets", async () => {
  const [id] = await importSessions(1);
  const before = await storedSession(id!);
  const entries = await recordingEntries(before.rawFile!);
  const onStep = async (step: string) => {
    if (step !== "written") return;
    const root = dirname(before.rawFile!);
    const staging = (await readdir(root)).sort().findLast((name) => name.endsWith(".staging"))!;
    const path = join(root, staging, "capture-manifest.json");
    const manifest = JSON.parse(await readFile(path, "utf8"));
    manifest.chunks.reverse();
    await writeFile(path, JSON.stringify(manifest));
  };
  expect(await runPass({ onStep })).toEqual({ ...NOTHING_TO_DO, failed: 1 });
  expect(await storedSession(id!)).toEqual(before);
  expect(await recordingEntries(before.rawFile!)).toEqual(entries);
}, 60_000);

test("repeated runs look at the files of a converted session only after its rows change", async () => {
  const [id] = await importSessions(1);
  const upToDate = new Map<number, string>();
  await runPass({ upToDate });
  await runPass({ upToDate });
  const { rawFile } = await storedSession(id!);
  await rename(rawFile!, `${rawFile}.away`);
  expect(await runPass({ upToDate })).toEqual(NOTHING_TO_DO);
  await client.execute({ sql: "UPDATE laps SET lap_number=lap_number+1 WHERE session_id=?", args: [id!] });
  expect(await runPass({ upToDate })).toEqual({ ...NOTHING_TO_DO, missing: 1 });
  await rename(`${rawFile}.away`, rawFile!);
}, 60_000);

/** Ways a stored recording can be unusable. */
const UNUSABLE: Record<string, { outcome: "failed" | "missing"; spoil: (path: string) => Promise<void> }> = {
  "cut off": { outcome: "failed", spoil: (path) => truncate(path, 20_000_000) },
  damaged: { outcome: "failed", spoil: async (path) => { const bytes = await readFile(path); bytes.fill(0xff, 10_000_000, 10_100_000); await writeFile(path, bytes); } },
  missing: { outcome: "missing", spoil: (path) => rename(path, `${path}.away`) },
};

test.each(Object.keys(UNUSABLE))("a %s recording keeps its laps and results, and is read again only after the file changes", async (kind) => {
  const { outcome, spoil } = UNUSABLE[kind]!;
  const [id] = await importSessions(1);
  await backfillLapConditions();
  await backfillSessionStrategies(() => {});
  const before = await storedSession(id!);
  const bytes = await readFile(before.rawFile!);
  const rows = await derivedRows(id!);
  await spoil(before.rawFile!);
  const spoiled = existsSync(before.rawFile!) ? await readFile(before.rawFile!) : null;

  expect(await runPass()).toEqual({ ...NOTHING_TO_DO, [outcome]: 1 });
  expect(await storedSession(id!)).toEqual(before);
  expect(await derivedRows(id!)).toEqual(rows);
  if (spoiled) expect((await readFile(before.rawFile!)).equals(spoiled)).toBeTrue();
  enableParserInstrumentation();
  resetParserInstrumentation();
  expect(await runPass()).toEqual(NOTHING_TO_DO);
  expect(getParserInstrumentation().sourceFramesScanned).toBe(0);

  await rm(before.rawFile!, { force: true });
  await writeFile(before.rawFile!, bytes);
  expect(await runPass()).toEqual({ ...NOTHING_TO_DO, compact: 1 });
}, 60_000);

test.each(["of an older version", "not calculated yet"])("a damaged recording does not spoil lap conditions that are %s, and a repair completes them", async (start) => {
  const [id] = await importSessions(1);
  await backfillLapConditions();
  const { conditions: fresh } = await derivedRows(id!);
  expect(fresh).toMatchObject([{ status: "ok" }]);
  const older = start === "of an older version";
  await client.execute({
    sql: older ? "UPDATE lap_conditions SET derivation_version='old', fuel_start=0.123 WHERE session_id=?" : "DELETE FROM lap_conditions WHERE session_id=?",
    args: [id!],
  });
  const { rawFile } = await storedSession(id!);
  const bytes = await readFile(rawFile!);
  await truncate(rawFile!, 2_001);
  expect(await runPass()).toEqual({ ...NOTHING_TO_DO, failed: 1 });
  await backfillLapConditions(undefined, undefined, ["f1-2025"]);
  expect((await derivedRows(id!)).conditions).toMatchObject([older ? { status: "ok", fuel_start: 0.123 } : { status: "unavailable" }]);
  expect(await backfillLapConditions(undefined, undefined, ["f1-2025"])).toMatchObject({ scanned: 0 });

  await writeFile(rawFile!, bytes);
  expect(await runPass()).toEqual({ ...NOTHING_TO_DO, compact: 1 });
  expect((await derivedRows(id!)).conditions).toEqual(fresh);
}, 60_000);

test.each(["compact", "plain"])("a power cut right after a %s recording was stored at a lower rate leaves a session that opens", async (layout) => {
  const [id] = await importSessions(1);
  await addArrivalTimes(id!);
  if (layout === "compact") await runPass();
  const { rawFile } = await storedSession(id!);
  await flushDatabaseToDisk();
  expect(await runSessionDownsampleNow({ mode: "all", targetHz: 50 })).toMatchObject({ convertedFiles: 1, failed: [] });
  expect(existsSync(rawFile!)).toBeFalse();
  expect(existsSync(await recordingAfterPowerCut(id!))).toBeTrue();
}, 60_000);

test("a recording stored at a lower rate keeps its original until the database could be saved to disk", async () => {
  const [id] = await importSessions(1);
  await addArrivalTimes(id!);
  const { rawFile } = await storedSession(id!);
  const reading = await readClient.transaction("read");
  await reading.execute("SELECT COUNT(*) FROM sessions");
  try {
    expect(await runSessionDownsampleNow({ mode: "all", targetHz: 50 })).toMatchObject({ convertedFiles: 1 });
    expect(existsSync(rawFile!)).toBeTrue();
  } finally {
    await reading.rollback();
  }
  await cleanupOrphanSessionFiles();
  expect(existsSync(rawFile!)).toBeFalse();
}, 60_000);

const MEANWHILE: Record<string, (id: number) => Promise<unknown>> = {
  // The pass has sole use of the recordings, so these are the row changes that a request can still make.
  deleted: (id) => client.execute({ sql: "DELETE FROM sessions WHERE id=?", args: [id] }),
  "given other lap boundaries": (id) => client.execute({ sql: "UPDATE laps SET raw_frame_count=raw_frame_count-1 WHERE session_id=?", args: [id] }),
};

test.each(Object.keys(MEANWHILE))("nothing is published for a session that is %s during the pass", async (change) => {
  const [id] = await importSessions(1);
  const { rawFile } = await storedSession(id!);
  const entries = await recordingEntries(rawFile!);
  const onStep = async (step: string) => { if (step === "renamed") await MEANWHILE[change]!(id!); };
  expect(await runPass({ onStep })).toEqual({ ...NOTHING_TO_DO, postponed: 1 });
  expect(await recordingEntries(rawFile!)).toEqual(entries);
  expect((await client.execute({ sql: "SELECT raw_file FROM sessions WHERE id=? AND raw_file<>?", args: [id!, rawFile!] })).rows).toEqual([]);
  expect((await client.execute({ sql: "SELECT 1 FROM recording_passes WHERE session_id=?", args: [id!] })).rows).toEqual([]);
  await rm(rawFile!, { force: true });
}, 60_000);

test("a delete or reprocess waits for the pass and then works on the converted session", async () => {
  const [id] = await importSessions(1);
  const before = await readableContent(id!);
  let reprocessed: Promise<unknown> | undefined;
  await runPass({ onStep: (step) => { if (step === "written") reprocessed = reprocessSession(id!); } });
  await reprocessed;
  expect(Bun.deepEquals(await readableContent(id!), before)).toBeTrue();
  const { rawFile } = await storedSession(id!);
  let deleted: Promise<unknown> | undefined;
  await client.execute({ sql: "DELETE FROM recording_passes WHERE session_id=?", args: [id!] });
  await runPass({ onStep: (step) => { if (step === "reading") deleted = deleteSession(id!); } });
  await deleted;
  created.delete(id!);
  await cleanupOrphanSessionFiles();
  expect(existsSync(dirname(rawFile!))).toBeFalse();
}, 60_000);

test("sessions of other games keep their files and results", async () => {
  const [id] = await importSessions(1);
  const directory = join(dirname(dirname(dirname((await storedSession(id!)).rawFile!))), "fm-2023", "own");
  await mkdir(directory, { recursive: true });
  const rawFile = join(directory, `${randomUUID()}.bin`);
  await writeFile(rawFile, Buffer.from("recorded by another game"));
  const other = Number((await client.execute({ sql: "INSERT INTO sessions(car_id, track_id, game_id, raw_file) VALUES('642','5','fm-2023',?) RETURNING id", args: [rawFile] })).rows[0]!.id);
  created.add(other);
  const lapId = Number((await client.execute({ sql: "INSERT INTO laps(session_id, lap_number, lap_time, raw_byte_offset, raw_frame_count) VALUES(?,1,90,12,100) RETURNING id", args: [other] })).rows[0]!.id);
  await client.execute({
    sql: `INSERT INTO lap_conditions(lap_id, session_id, game_id, car_id, track_id, lap_seconds, recorded_at, fuel_start, derivation_version)
      VALUES(?, ?, 'fm-2023', '642', '5', 90, '2026-01-01T00:00:00.000Z', 0.7, ?)`,
    args: [lapId, other, lapConditionsVersion("fm-2023")],
  });
  expect(lapConditionsVersion("fm-2023")).not.toContain(TELEMETRY_PARSER_VERSIONS["f1-2025"]);
  const rows = await derivedRows(other);
  await runPass();
  await backfillLapConditions(undefined, undefined, ["f1-2025"]);
  expect(await derivedRows(other)).toEqual(rows);
  expect(await readFile(rawFile, "utf8")).toBe("recorded by another game");
}, 60_000);
