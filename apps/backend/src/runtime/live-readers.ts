import type { AccSharedMemoryReader } from "@raceiq/game-acc/shared-memory";
import type { SharedMemoryBuffers } from "../live-worker/protocol";
import type { IRacingTelemetrySource } from "@raceiq/game-iracing/source";
import type { AMS2TelemetrySource } from "@raceiq/game-ams2/source";
import type { LMUTelemetrySource } from "@raceiq/game-lmu/source";

export interface AcEvoSource {
  start(): void;
  stop(): Promise<void>;
  getDebugBuffers(): SharedMemoryBuffers | null | Promise<SharedMemoryBuffers | null>;
}

let accReader: AccSharedMemoryReader | null = null;
let acEvoReader: AcEvoSource | null = null;
let iracingSource: IRacingTelemetrySource | null = null;
let lmuSource: LMUTelemetrySource | null = null;

export function setAccReader(reader: AccSharedMemoryReader | null): void {
  accReader = reader;
}

export function setAcEvoReader(reader: AcEvoSource | null): void {
  acEvoReader = reader;
}

export function setIracingSource(reader: IRacingTelemetrySource | null): void {
  iracingSource = reader;
}
export function setLmuSource(source: LMUTelemetrySource | null): void {
  lmuSource = source;
}


export function getAccReader(): AccSharedMemoryReader | null {
  return accReader;
}

export function getAcEvoReader(): AcEvoSource | null {
  return acEvoReader;
}

export function getIracingSource(): IRacingTelemetrySource | null {
  return iracingSource;
}

export function getLmuSource(): LMUTelemetrySource | null {
  return lmuSource;
}


let ams2Source: AMS2TelemetrySource | null = null;
export function getAms2Source(): AMS2TelemetrySource | null {return ams2Source;}
export function setAms2Source(source: AMS2TelemetrySource | null): void {ams2Source=source;}
