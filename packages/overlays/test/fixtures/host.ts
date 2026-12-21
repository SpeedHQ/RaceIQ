import type { OverlaysHost } from "../../contracts";
import { installOverlaysHost } from "../../ui/host";

/** Installs only the lap-time formatter, for pure formatting tests that reach the host module. */
export function installLapTimeHost(): void {
  installOverlaysHost({
    formatLapTime: (seconds) => {
      if (seconds <= 0) return "--:--.---";
      const minutes = Math.floor(seconds / 60);
      return `${minutes}:${(seconds - minutes * 60).toFixed(3).padStart(6, "0")}`;
    },
  } as OverlaysHost);
}
