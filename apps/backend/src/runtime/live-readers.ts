import type { AccSharedMemoryReader } from "@raceiq/game-acc/shared-memory";
import type { AcEvoSharedMemoryReader } from "@raceiq/game-ac-evo/shared-memory";
import type { LiveWorkerHost } from "../live-worker/host";
import type { SharedMemoryBuffers } from "../live-worker/protocol";
import type { IRacingTelemetrySource } from "@raceiq/game-iracing/source";
import type { RaceRoomTelemetrySource } from "@raceiq/game-raceroom/source";
import type { AMS2TelemetrySource } from "@raceiq/game-ams2/source";
import type { LMUTelemetrySource } from "@raceiq/game-lmu/source";

let liveWorker: Pick<LiveWorkerHost, "getDebugBuffers"> | null = null;

export function setLiveWorker(worker: Pick<LiveWorkerHost, "getDebugBuffers"> | null): void {
  liveWorker = worker;
}

/** Current shared memory of a running Kunos game, wherever its reader runs. */
export async function readSharedMemory(game: "acc" | "ac-evo"): Promise<SharedMemoryBuffers | null> {
  if (liveWorker) return liveWorker.getDebugBuffers(game);
  return (game === "acc" ? accReader : acEvoReader)?.getDebugBuffers() ?? null;
}

let accReader: AccSharedMemoryReader | null = null;
let acEvoReader: AcEvoSharedMemoryReader | null = null;
let iracingSource: IRacingTelemetrySource | null = null;
let lmuSource: LMUTelemetrySource | null = null;

export function setAccReader(reader: AccSharedMemoryReader | null): void {
  accReader = reader;
}

export function setAcEvoReader(reader: AcEvoSharedMemoryReader | null): void {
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

export function getAcEvoReader(): AcEvoSharedMemoryReader | null {
  return acEvoReader;
}

export function getIracingSource(): IRacingTelemetrySource | null {
  return iracingSource;
}

export function getLmuSource(): LMUTelemetrySource | null {
  return lmuSource;
}


let raceRoomSource: RaceRoomTelemetrySource | null = null;
export function getRaceRoomSource(): RaceRoomTelemetrySource | null { return raceRoomSource; }
export function setRaceRoomSource(source: RaceRoomTelemetrySource | null): void { raceRoomSource = source; }

let ams2Source: AMS2TelemetrySource | null = null;
export function getAms2Source(): AMS2TelemetrySource | null {return ams2Source;}
export function setAms2Source(source: AMS2TelemetrySource | null): void {ams2Source=source;}
