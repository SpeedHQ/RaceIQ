import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** Test-only counters for parser and LMU opponent-index work. */
interface ParserInstrumentation {
  sourceFramesScanned: number;
  parserStatePrimes: number;
  indexSamplesMaterialized: number;
  fullPacketsMaterialized: number;
}

export interface LmuOpponentIndexInstrumentation extends ParserInstrumentation {
  playerPacketsDecoded: number;
  artifactsWritten: number;
  bytesWritten: number;
  framesWritten: number;
  /** Opponent lap files read. */
  artifactsRead: number;
  playerArtifactsRead: number;
  /** Times an opponent companion file was opened. */
  companionOpens: number;
  bytesRead: number;
  framesDecoded: number;
  buildDurationMs: number;
  processCpuUserMicros: number;
  processCpuSystemMicros: number;
  peakProcessRssBytes: number;
}

const metricsFile = process.env.RACEIQ_LMU_OPPONENT_INDEX_TEST_METRICS_FILE ?? null;
let enabled = metricsFile !== null;
let counters: ParserInstrumentation = empty();
let indexCounters = emptyIndexCounters();
let metricsWrite = Promise.resolve();

function empty(): ParserInstrumentation {
  return { sourceFramesScanned: 0, parserStatePrimes: 0, indexSamplesMaterialized: 0, fullPacketsMaterialized: 0 };
}

type IndexCounters = Pick<LmuOpponentIndexInstrumentation,
  "sourceFramesScanned" | "artifactsWritten" | "bytesWritten" | "framesWritten" |
  "artifactsRead" | "playerArtifactsRead" | "companionOpens" | "bytesRead" | "framesDecoded" | "buildDurationMs" |
  "processCpuUserMicros" | "processCpuSystemMicros" | "peakProcessRssBytes">;

function emptyIndexCounters(): IndexCounters {
  return {
    sourceFramesScanned: 0, artifactsWritten: 0, bytesWritten: 0, framesWritten: 0,
    artifactsRead: 0, playerArtifactsRead: 0, companionOpens: 0, bytesRead: 0, framesDecoded: 0, buildDurationMs: 0,
    processCpuUserMicros: 0, processCpuSystemMicros: 0, peakProcessRssBytes: 0,
  };
}

function snapshot(): LmuOpponentIndexInstrumentation {
  const parser = getParserInstrumentation();
  return {
    ...parser,
    ...indexCounters,
    sourceFramesScanned: parser.sourceFramesScanned + indexCounters.sourceFramesScanned,
    playerPacketsDecoded: parser.fullPacketsMaterialized,
  };
}

function persistMetrics(): void {
  if (!metricsFile) return;
  const content = JSON.stringify(snapshot());
  const temporary = `${metricsFile}.${process.pid}.tmp`;
  metricsWrite = metricsWrite.then(async () => {
    await mkdir(dirname(metricsFile), { recursive: true });
    await writeFile(temporary, content);
    await rename(temporary, metricsFile);
  }).catch(() => undefined);
}

export function enableParserInstrumentation(value = true): void {
  enabled = value || metricsFile !== null;
  if (enabled) persistMetrics();
}
export function resetParserInstrumentation(): void {
  counters = empty();
  persistMetrics();
}
export function getParserInstrumentation(): ParserInstrumentation { return { ...counters }; }
export function countSourceFrameScanned(): void { if (enabled) counters.sourceFramesScanned++; }
export function countParserStatePrime(): void { if (enabled) counters.parserStatePrimes++; }
export function countIndexSampleMaterialized(): void { if (enabled) counters.indexSamplesMaterialized++; }
export function countFullPacketMaterialized(): void { if (enabled) counters.fullPacketsMaterialized++; }

export function enableLmuOpponentIndexInstrumentation(value = true): void {
  enabled = value || metricsFile !== null;
  if (enabled) persistMetrics();
}
export function resetLmuOpponentIndexInstrumentation(): void {
  counters = empty();
  indexCounters = emptyIndexCounters();
  persistMetrics();
}
export function isLmuOpponentIndexInstrumentationEnabled(): boolean { return enabled; }
export function getLmuOpponentIndexInstrumentation(): LmuOpponentIndexInstrumentation { return snapshot(); }
export function recordLmuOpponentIndexMetrics(
  metrics: Partial<LmuOpponentIndexInstrumentation>,
): void {
  if (!enabled) return;
  if (metrics.sourceFramesScanned !== undefined) indexCounters.sourceFramesScanned += metrics.sourceFramesScanned;
  if (metrics.artifactsWritten !== undefined) indexCounters.artifactsWritten += metrics.artifactsWritten;
  if (metrics.bytesWritten !== undefined) indexCounters.bytesWritten += metrics.bytesWritten;
  if (metrics.framesWritten !== undefined) indexCounters.framesWritten += metrics.framesWritten;
  if (metrics.artifactsRead !== undefined) indexCounters.artifactsRead += metrics.artifactsRead;
  if (metrics.playerArtifactsRead !== undefined) indexCounters.playerArtifactsRead += metrics.playerArtifactsRead;
  if (metrics.companionOpens !== undefined) indexCounters.companionOpens += metrics.companionOpens;
  if (metrics.bytesRead !== undefined) indexCounters.bytesRead += metrics.bytesRead;
  if (metrics.framesDecoded !== undefined) indexCounters.framesDecoded += metrics.framesDecoded;
  if (metrics.buildDurationMs !== undefined) indexCounters.buildDurationMs += metrics.buildDurationMs;
  if (metrics.processCpuUserMicros !== undefined) indexCounters.processCpuUserMicros += metrics.processCpuUserMicros;
  if (metrics.processCpuSystemMicros !== undefined) indexCounters.processCpuSystemMicros += metrics.processCpuSystemMicros;
  if (metrics.peakProcessRssBytes !== undefined) indexCounters.peakProcessRssBytes = Math.max(indexCounters.peakProcessRssBytes, metrics.peakProcessRssBytes);
  persistMetrics();
}
