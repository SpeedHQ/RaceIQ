export interface RecordingDirectoryPreflight {
  current: string;
  destination: string;
  containsFiles: boolean;
}

export interface RecordingDirectoryMoveStatus {
  operationId: string | null;
  state: "idle" | "moving" | "complete" | "error";
  phase: "copying" | "committing" | "removing-sources" | null;
  completedFiles: number;
  totalFiles: number;
  directory: string;
  code: string | null;
  error: string | null;
}

export interface RecordingLayoutMigrationStatus {
  directory: string;
  destinationDirectory: string | null;
  fileCount: number;
  sessionCount: number;
  progress: {
    status: "idle" | "running" | "success" | "partial" | "error";
    phase: "waiting-for-session" | "organizing" | "relocating" | null;
    done: number;
    total: number;
    migrated: number;
    failed: number;
    error: string | null;
  };
}

export interface GameStorageStats {
  binCount: number;
  gzCount: number;
  binBytes: number;
  gzBytes: number;
}

export interface SessionStorageStats {
  total: number;
  binCount: number;
  gzCount: number;
  totalBytes: number;
  binBytes: number;
  gzBytes: number;
  byGame: Record<string, GameStorageStats>;
  diskTotal: number;
  diskFree: number;
}

export interface WheelOption {
  id: string;
  name: string;
  src: string;
}

export interface AiProviderSummary {
  id: string;
  name: string;
  ready?: boolean;
}

export type CodexUsage =
  | { status: "available"; windows: { usedPercent: number; windowDurationMins: number | null; resetsAt: number | null }[] }
  | { status: "cli_missing" | "sign_in_required" | "quota_unavailable" | "read_failed" };
