import { RACEROOM_DUMP_FORMAT } from "@raceiq/capture-formats/raceroom/dump";
import { SharedMemoryDumpRecorder } from "@raceiq/capture-formats/shared-memory/dump-recorder";
import { decodeRaceRoomFrame } from "./frame";

export class RaceRoomDumpRecorder extends SharedMemoryDumpRecorder {
  constructor() {
    super(RACEROOM_DUMP_FORMAT, "raceroom", (frame) => decodeRaceRoomFrame(frame) !== null);
  }
}
