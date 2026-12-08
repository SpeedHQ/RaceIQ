import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { generateLapSvg, generateRawSvg } from "./svg";

const OUTPUT_DIR = "packages/test-fixtures/e2e/output";

/** Minimal lap shape needed for visualization output. */
export interface VisualizableLap {
  lapNumber: number;
  lapTime: number;
  isValid: boolean;
  invalidReason: string | null;
  packets: TelemetryPacket[];
}

/**
 * Generate raw + per-lap SVG and GIF visualizations for a recording, in one call.
 *
 * Output goes to `packages/test-fixtures/e2e/output/<recording-basename>/`. Directory is created
 * if missing. Lap GIFs/SVGs include lapTime and valid-status labels.
 */
export function generateRecordingVisualizations(
  recordingFile: string,
  laps: VisualizableLap[],
  rawPackets: TelemetryPacket[]
): void {
  const outputDir = join(OUTPUT_DIR, recordingFile.replace(/\.bin(\.gz)?$/, ""));
  // Wipe stale artifacts — prior runs may have produced more/different laps
  // (e.g. lap-5.svg from an older detector) that would linger otherwise.
  rmSync(outputDir, { recursive: true, force: true });
  mkdirSync(outputDir, { recursive: true });

  generateRawSvg(rawPackets, outputDir);

  for (const lap of laps) {
    const meta = {
      lapTime: lap.lapTime,
      isValid: lap.isValid,
      invalidReason: lap.invalidReason,
    };
    generateLapSvg(lap.packets, lap.lapNumber, outputDir, undefined, meta);
  }
}
