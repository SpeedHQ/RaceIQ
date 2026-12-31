import { AMS2_DUMP_FORMAT } from "@raceiq/capture-formats/ams2/dump";
import { SharedMemoryDumpRecorder } from "@raceiq/capture-formats/shared-memory/dump-recorder";
import { decodeAMS2Frame } from "./frame";

export interface AMS2RecorderContract {
  readonly recording: boolean;
  start(directory?: string): string;
  writeFrame(frame: Buffer): void;
  flush(): void;
  stop(): Promise<void>;
}

export class AMS2DumpRecorder extends SharedMemoryDumpRecorder implements AMS2RecorderContract {
  constructor() {
    super(AMS2_DUMP_FORMAT, "ams2", (frame) => decodeAMS2Frame(frame) !== null);
  }
}
