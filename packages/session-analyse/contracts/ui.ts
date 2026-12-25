import type { VersionKind } from "@raceiq/shared/racing/experiments/focus";

export interface ReviewExperiment { kind: VersionKind; experimentId: number; driverComment?: string | null; notes?: string | null }
