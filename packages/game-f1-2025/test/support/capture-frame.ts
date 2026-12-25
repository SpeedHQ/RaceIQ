import { F1_HEADER_SIZE } from "@raceiq/capture-formats/f1-2025/f1-wire";

export function frame(data: Buffer): Buffer {
  return Buffer.concat([Buffer.alloc(F1_HEADER_SIZE), data]);
}
