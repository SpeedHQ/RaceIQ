import { eq } from "drizzle-orm";
import { readFileSync, writeFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { resolve } from "node:path";
import { decodeZstdPieces, isZstdPieces } from "@raceiq/capture-formats/session/zstd-pieces";
import { client, db } from "@raceiq/db";
import { initDb } from "@raceiq/db/init";
import { sessions } from "@raceiq/db/schema";
import { drainSessionRecorderWrites, lapDetector, liveEngineerSession, processPacket, setRadioOutput } from "@raceiq/backend-core/telemetry/live-pipeline";
import { liveScreenStandings } from "@raceiq/backend-core/live-strategy/screen-standings/live";
import { cacheSet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { getSessionLaps } from "@raceiq/backend-core/db/lap-read-queries";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { setRacingLineBuildRunner } from "@raceiq/backend-core/racing-line/worker";
import { flushLiveStrategyQueue } from "@raceiq/race-strategy-core/server";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { mulberry32 } from "@raceiq/experiments/comparison/compare";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { readRecordedTelemetry } from "@raceiq/game-servers/replay-packets";
import { ENGINEER_ANSWER_TIMEOUT_MS, type EngineerBrief, type EngineerQueryPort } from "@raceiq/shared/racing/live/engineer-questions";
import type { ScreenRow } from "@raceiq/shared/telemetry/live/screen-standings";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { initServerGameAdapters } from "../../src/games/init";
import { answerWithModel, type EngineerExchange } from "../../src/runtime/race-engineer-answer";
import { REMEMBERED_EXCHANGES } from "../../src/runtime/race-engineer-conversation";
import { createEngineerQueryPort, engineerCurrentLap } from "../../src/runtime/race-engineer-queries";
import { workerJobs } from "../../src/worker-pool/jobs";
import { createEngineerRecord } from "../../src/runtime/race-engineer-record";
import { readManifestChunks } from "../capture-manifest-chunks";

const BOARD_READ_MS = 1_000;
const CHUNK_MAX_BYTES = 2 ** 30;
const MIN_SPEED_MPS = 15;
const MAX_LAP_CLOCK_S = 600;
/** A saved lap and the replayed telemetry are the same lap when their times are this close. */
const LAP_TIME_MATCH_S = 0.5;
const RESULT_PREVIEW_CHARS = 700;
const NAMES = ["L. Norris", "O. Piastri", "M. Verstappen", "C. Leclerc", "G. Russell", "L. Hamilton", "K. Antonelli", "C. Sainz", "A. Albon", "F. Alonso", "L. Stroll", "P. Gasly", "E. Ocon", "N. Hulkenberg", "Y. Tsunoda", "O. Bearman"];

/** `{ahead}` and `{behind}` become the surname of that car. */
const QUESTIONS = [
  "What is the time to the car ahead?",
  "What's {ahead}'s lap time?",
  "How far behind is the car behind?",
  "What was my last lap time?",
  "How is my car balance?",
  "Am I catching {ahead}?",
  "What's {behind}'s best lap?",
  "How is my driving?",
  "Where am I scrubbing the front tires?",
  "What position am I in?",
  "How much fuel do I have left?",
  "Where am I losing the most time?",
  "Is {behind} faster than me?",
  "What did I ask you first?",
  "Should I brake later into turn one?",
  "How are my tires?",
  "Who is ahead of me?",
  "What was my best lap?",
];

const [directory, count = "18", seed = "7", storedNames = "[]"] = process.argv.slice(2);
await initDb();
initGameAdapters();
initServerGameAdapters();
registerDriverProfileLapNotifier(() => {});
// On this thread the lap jobs see the laps that the replay keeps in memory.
runWorkerJobsInline(workerJobs);
setRacingLineBuildRunner(async () => ({ status: "insufficient-data", reason: "too-few-laps" }));

const random = mulberry32(Number(seed));

let clockMs = Date.now();
Date.now = () => clockMs;

const names = new Map<string, string>(JSON.parse(storedNames));
const nameOf = (carId: string): string => names.get(carId) ?? names.set(carId, NAMES[names.size % NAMES.length]!).get(carId)!;
const cell = (text: string) => ({ text, confidence: 1 });
let boardSequence = 0;

const boardRow = (position: number, name: string, gapS: number, over: Partial<ScreenRow>): ScreenRow => ({
  position: cell(String(position)), name: cell(name), gap: cell(gapS.toFixed(1)), carNumber: cell(String([...names.values(), "You"].indexOf(name) + 10)),
  gapColor: null, penalty: null, pitStops: null, offLap: false, inPit: false, isPlayer: false, ...over,
});
const gapTrendNow = () => liveEngineerSession()?.history.latest?.gapTrend;
type Neighbour = NonNullable<ReturnType<typeof gapTrendNow>>["ahead"];
const neighbourRow = (near: Neighbour, position: number, gapColor: ScreenRow["gapColor"]): ScreenRow[] =>
  near?.carId && position > 0 ? [boardRow(position, nameOf(near.carId), near.gapS, { gapColor })] : [];

/** Recordings do not hold the board, so this one shows the gaps RaceIQ measured, with a made-up name for a car whose driver was not stored. */
function showBoard({ RacePosition }: TelemetryPacket): void {
  const trend = gapTrendNow();
  if (!trend || RacePosition < 1) return;
  const rows = [
    ...neighbourRow(trend.ahead, RacePosition - 1, "green"),
    boardRow(RacePosition, "You", 0, { isPlayer: true }),
    ...neighbourRow(trend.behind, RacePosition + 1, "red"),
  ];
  liveScreenStandings.read({ version: 1, gameId: "ac-evo", sequence: boardSequence++, capturedAgoMs: 0, rows, lapCount: null, tire: null });
}

const spokenCalls: { lap: number; atS: number; text: string }[] = [];
let drivenNow: TelemetryPacket | null = null;
setRadioOutput({
  line: ({ text, family }) => {
    if (drivenNow && family === "race-engineer") spokenCalls.push({ lap: drivenNow.LapNumber, atS: drivenNow.CurrentLap, text });
  },
  beep() {},
  reset() {},
});

const printSection = (title: string, lines: readonly string[]): void => console.log([`\n${title}`, ...lines.map((line) => `  ${line}`)].join("\n"));

async function reportStrategy(): Promise<void> {
  const { session } = lapDetector;
  const { rows } = await client.execute({ sql: "SELECT type, lap, payload FROM events WHERE session_id = ? AND source = 'race-strategy' ORDER BY id", args: [session?.sessionId ?? null] });
  printSection("Strategy events", rows.map(({ type, lap, payload }) => `Lap ${lap}: ${type} ${JSON.stringify(JSON.parse(String(payload)).payload)}`));
  printSection("Callouts", spokenCalls.map(({ lap, atS, text }) => `Lap ${lap} at ${atS.toFixed(0)} s: ${text}`));
}

const exchanges: EngineerExchange[] = [];
const record = createEngineerRecord(() => lapDetector.session, () => engineerCurrentLap());
const livePort = createEngineerQueryPort();
let lastDiscussedCarId: string | null = null;
let failures = 0;

const seconds = (value: number | null | undefined): string => value == null ? "-" : value.toFixed(2);
const surname = (near: Neighbour, side: string): string => near?.carId ? nameOf(near.carId).split(" ").at(-1)! : `the car ${side}`;
const truthOf = (near: Neighbour, side: string): string => near ? `${side} ${surname(near, side)} ${seconds(near.gapS)} s, last ${seconds(near.pace?.lastLapS)}, best ${seconds(near.pace?.bestLapS)}` : `${side} -`;

function watchedPort(packet: TelemetryPacket, results: string[]): EngineerQueryPort {
  return { brief: () => livePort.brief(), query: async (tool, args, context) => {
    showBoard(packet);
    const result = await livePort.query(tool, args, context);
    if ((tool === "get_gaps" || tool === "compare_section") && result.status === "ok") lastDiscussedCarId = (result.data as { carId: string | null }).carId;
    results.push(`${tool} ${JSON.stringify(args)} -> ${JSON.stringify(result)}`);
    return result;
  } };
}

async function spokenAnswer(text: string, brief: EngineerBrief, port: EngineerQueryPort): Promise<{ answer: string; tools: string[]; firstMs: number }> {
  const started = performance.now();
  const tools: string[] = [];
  const texts: { text: string; atMs: number }[] = [];
  for await (const event of answerWithModel({
    questionId: crypto.randomUUID(), text, brief, sessionLog: await record.read(), port, exchanges: exchanges.slice(-REMEMBERED_EXCHANGES), lastDiscussedCarId, language: "en", signal: AbortSignal.timeout(ENGINEER_ANSWER_TIMEOUT_MS),
  })) {
    if (event.type === "tool") { tools.push(event.name); texts.length = 0; }
    if (event.type === "text") texts.push({ text: event.text, atMs: performance.now() - started });
  }
  const [{ atMs: firstMs } = { atMs: 0 }] = texts;
  return { answer: texts.map(({ text: part }) => part).join("").trim(), tools, firstMs };
}

function report(answer: string, tools: readonly string[], firstMs: number, results: readonly string[]): void {
  const isAnswered = !/^$|^\[failed|isn.t available/i.test(answer);
  if (!isAnswered) failures++;
  console.log(`  A: ${answer}\n  ${isAnswered ? "" : "NO ANSWER, "}${Math.round(firstMs)} ms, tools: ${tools.join(", ")}`);
  for (const result of results) console.log(`    ${result.slice(0, RESULT_PREVIEW_CHARS)}`);
}

async function ask(template: string, packet: TelemetryPacket): Promise<void> {
  const trend = gapTrendNow();
  if (!trend) throw Error(`There is no live session at lap ${packet.LapNumber}`);
  const { ahead, behind } = trend;
  const text = template.replace("{ahead}", surname(ahead, "ahead")).replace("{behind}", surname(behind, "behind"));
  showBoard(packet);
  const brief = await livePort.brief();
  if (!brief) throw Error(`There is no live session at lap ${packet.LapNumber}`);
  console.log(`\nLap ${packet.LapNumber} at ${packet.CurrentLap.toFixed(0)} s, P${packet.RacePosition}. ${truthOf(ahead, "ahead")} | ${truthOf(behind, "behind")}\n  Q: ${text}`);
  record.add("driver-asked", text);
  const results: string[] = [];
  const { answer, tools, firstMs } = await spokenAnswer(text, brief, watchedPort(packet, results))
    .catch((error: unknown) => ({ answer: `[failed: ${String(error)}]`, tools: [], firstMs: 0 }));
  report(answer, tools, firstMs, results);
  record.add("engineer-answered", answer);
  exchanges.push({ question: text, answer });
}

const questions = Array.from({ length: Number(count) }, (_, index) => QUESTIONS[index % QUESTIONS.length]!);
const packets: TelemetryPacket[] = [];
/** RaceIQ compresses a finished recording later, when nothing is being recorded. */
function unpacked(path: string): string {
  const stored = readFileSync(path);
  if (!isZstdPieces(stored)) return path;
  const plain = resolve(process.env.DATA_DIR!, "chunk.bin");
  writeFileSync(plain, decodeZstdPieces(stored, CHUNK_MAX_BYTES));
  return plain;
}
// A chunk starts with the last frames of the one before it.
for (const { path } of readManifestChunks(directory!)) {
  const recordedUntilMs = packets.at(-1)?.TimestampMS ?? -Infinity;
  for (const packet of readRecordedTelemetry("ac-evo", unpacked(resolve(directory!, path))).packets) if (packet.TimestampMS > recordedUntilMs) packets.push(packet);
}
// Questions come while the car drives, from the first lap that has one behind it.
const driving = packets.flatMap(({ LapNumber, Speed, CurrentLap }, index) => LapNumber >= 2 && Speed > MIN_SPEED_MPS && CurrentLap < MAX_LAP_CLOCK_S ? [index] : []);
const askAt = questions.map((_, index) => driving[Math.floor((index + random()) * driving.length / questions.length)]!);
console.log(`${packets.length} packets, ${questions.length} questions`);

const drivenLaps: TelemetryPacket[][] = [];
let lastBoardMs = -Infinity;
const baseMs = clockMs - packets[0]!.TimestampMS;
for (const [index, packet] of packets.entries()) {
  clockMs = baseMs + packet.TimestampMS;
  const lap = drivenLaps.at(-1);
  if (lap && packet.CurrentLap > lap.at(-1)!.CurrentLap - 1) lap.push(packet);
  else drivenLaps.push([packet]);
  drivenNow = packet;
  await processPacket(packet, undefined, packet.TimestampMS);
  // The event bus delivers on its own fiber, which waits for a free event loop.
  await setImmediate();
  if (clockMs - lastBoardMs >= BOARD_READ_MS) {
    lastBoardMs = clockMs;
    showBoard(packet);
    await drainSessionRecorderWrites();
    await flushLiveStrategyQueue();
  }
  if (askAt[0] !== index) continue;
  await drainSessionRecorderWrites();
  const { session } = lapDetector;
  // The replay records no file, so finished laps are handed to the lap tools from memory.
  if (session) await db.update(sessions).set({ captureLayoutVersion: null }).where(eq(sessions.id, session.sessionId));
  if (session?.gameId) for (const lap of await getSessionLaps(session.gameId, session.sessionId)) {
    const telemetry = drivenLaps.find((driven) => Math.abs(driven.at(-1)!.CurrentLap - lap.lapTime) < LAP_TIME_MATCH_S);
    if (telemetry) cacheSet(lap.id, telemetry);
  }
  while (askAt[0] === index) { askAt.shift(); await ask(questions.shift()!, packet); }
}
await flushLiveStrategyQueue();
await reportStrategy();
if (Number(count) > 0) console.log(`\n${failures === 0 ? "Every question was answered" : `${failures} questions got no answer`}`);
process.exit(failures === 0 ? 0 : 1);
