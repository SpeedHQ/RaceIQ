import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

export type DesktopUpdateProgress = { type: "update-progress"; stage: "downloading" | "installing"; percent: number };

type HostMessage =
  | { type: "raceiq-update-check" }
  | { type: "raceiq-update-progress"; stage: "downloading" | "installing"; percent?: number }
  | { type: "raceiq-update-progress"; stage: "error"; message: string };

export interface DesktopUpdateStatus {
  updateAvailable: boolean;
  error?: string;
}

/**
 * JSON lines between the backend and the native desktop host. The backend asks the host to
 * install a version; the host reports progress back, then stops and replaces the backend.
 */
export function createDesktopUpdateChannel(output: Writable, broadcast: (progress: DesktopUpdateProgress) => void) {
  let pending: { resolve: () => void; reject: (error: Error) => void } | null = null;
  const send = (message: object) => output.write(`${JSON.stringify(message)}\n`);

  function settle(error?: Error) {
    const install = pending;
    pending = null;
    if (error) install?.reject(error);
    else install?.resolve();
  }

  return {
    /** Resolves once the host starts installing; rejects with the host's error. */
    requestInstall(version: string): Promise<void> {
      if (pending) return Promise.reject(new Error("An update is already being installed"));
      const install = Promise.withResolvers<void>();
      pending = install;
      send({ type: "raceiq-update-install", protocolVersion: 1, version });
      return install.promise;
    },

    listen(input: Readable, check: () => Promise<DesktopUpdateStatus>, onClose?: () => void) {
      const lines = createInterface({ input });
      lines.on("close", () => onClose?.());
      lines.on("line", (line) => {
        let message: HostMessage;
        try {
          message = JSON.parse(line) as HostMessage;
        } catch {
          return;
        }
        if (message.type === "raceiq-update-check") {
          void check().then((status) => send({ type: "raceiq-update-status", ...status }));
        } else if (message.type === "raceiq-update-progress") {
          if (message.stage === "error") {
            settle(new Error(message.message));
          } else if (message.stage === "installing") {
            broadcast({ type: "update-progress", stage: "installing", percent: 100 });
            settle();
          } else {
            broadcast({ type: "update-progress", stage: "downloading", percent: message.percent ?? 0 });
          }
        }
      });
    },
  };
}
