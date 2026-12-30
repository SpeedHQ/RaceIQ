import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { Corner } from "@raceiq/backend-core/lap-analysis/corners";
import type { SvmDocument } from "@raceiq/game-lmu-metadata/setups/svm";
import type { ArmComparison, CompareArmsOptions } from "@raceiq/experiments/comparison/compare";
import type { OutcomeMetricId } from "@raceiq/experiments/comparison/metrics";

export type AccGameId = "acc" | "ac-evo" | "lmu";

export type GuardedSetup =
  | {
      ok: true;
      baseDir: string;
      realPath: string;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      setup: any;
      /** True when source is binary `.carsetup`; `setup` contains decoded knob values. */
      readOnly?: true;
      relativePath?: undefined;
    }
  | {
      ok: true;
      baseDir: null;
      realPath: string;
      setup: SvmDocument;
      readOnly?: undefined;
      /** Path below the LMU Settings folder; the form versions store. */
      relativePath: string;
    }
  | { ok: false; status: 400 | 404 | 409 | 500; error: string };

/** Backend-app services the setups routes depend on; supplied at route registration. */
export interface SetupsServerServices {
  getSetupsBaseDir: (gameId: AccGameId, opts?: { create?: boolean }) => Promise<string | null>;
  resolveGuardedSetupFile: (gameId: AccGameId, filePath: string) => Promise<GuardedSetup>;
  resolveLapCorners: (
    trackIdentity: string | null | undefined,
    gameId: string | null | undefined,
    telemetry: TelemetryPacket[],
    options?: { saveDetected?: boolean; segments?: readonly NamedSegment[] },
  ) => Promise<Corner[]>;
  selectCleanLaps: (laps: LapMeta[]) => { clean: LapMeta[] };
  captureF1SetupFromLaps: (experimentId: number, allowedLapIds?: readonly number[]) => Promise<string | null>;
  loadArmComparison: (sessionId: number, aTestId: number, bTestId: number, metricId: OutcomeMetricId, opts?: CompareArmsOptions) => Promise<ArmComparison>;
}
