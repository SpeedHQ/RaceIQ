import { createInterface } from "node:readline";
import type { Readable } from "node:stream";

export type DesktopUpdateProgress = { type: "update-progress"; stage: "downloading" | "installing"; percent: number };

type HostMessage =
  | ({ type: "raceiq-update-status" } & DesktopUpdateStatus)
  | { type: "raceiq-update-progress"; stage: "downloading" | "installing"; percent?: number }
  | { type: "raceiq-update-progress"; stage: "error"; message: string };

/** Result of the host's updater check: the installable newer version with its `latest.json` notes, or none. */
export type DesktopUpdateStatus = { version: string | null; notes?: string | null; date?: string | null } | { error: string };

/**
 * JSON lines between the backend and the native desktop host. The host checks for updates on its
 * own schedule and reports each result; the backend can ask for an immediate check, and asks the
 * host to install a version; the host reports progress back, then stops and replaces the backend.
 */
export function createDesktopUpdateChannel(output: { write(text: string): unknown }, broadcast: (progress: DesktopUpdateProgress) => void) {
  let pending: { resolve: () => void; reject: (error: Error) => void } | null = null;
  let checks: ((status: DesktopUpdateStatus) => void)[] = [];
  const send = (message: object) => output.write(`${JSON.stringify(message)}\n`);

  function settle(error?: Error) {
    const install = pending;
    pending = null;
    if (error) install?.reject(error);
    else install?.resolve();
  }

  return {
    /** Asks the host to check now; resolves with the next status the host reports, once applied. */
    requestCheck(): Promise<DesktopUpdateStatus> {
      const check = Promise.withResolvers<DesktopUpdateStatus>();
      checks.push(check.resolve);
      if (checks.length === 1) send({ type: "raceiq-update-check" });
      return check.promise;
    },

    /** Resolves once the host starts installing; rejects with the host's error. */
    requestInstall(version: string): Promise<void> {
      if (pending) return Promise.reject(new Error("An update is already being installed"));
      const install = Promise.withResolvers<void>();
      pending = install;
      send({ type: "raceiq-update-install", protocolVersion: 1, version });
      return install.promise;
    },

    /**
     * `onStatus` applies each host check result before waiting `requestCheck` callers resolve.
     * `onMessage` receives every other JSON object the host writes, such as overlay messages.
     */
    listen(input: Readable, onStatus: (status: DesktopUpdateStatus) => void, onClose?: () => void, onMessage?: (message: unknown) => void) {
      const lines = createInterface({ input });
      lines.on("close", () => onClose?.());
      lines.on("line", (line) => {
        let message: HostMessage;
        try {
          message = JSON.parse(line) as HostMessage;
        } catch {
          return;
        }
        if (message.type === "raceiq-update-status") {
          const { type: _, ...status } = message;
          onStatus(status);
          const waiting = checks;
          checks = [];
          for (const resolve of waiting) resolve(status);
        } else if (message.type === "raceiq-update-progress") {
          if (message.stage === "error") {
            settle(new Error(message.message));
          } else if (message.stage === "installing") {
            broadcast({ type: "update-progress", stage: "installing", percent: 100 });
            settle();
          } else {
            broadcast({ type: "update-progress", stage: "downloading", percent: message.percent ?? 0 });
          }
        } else {
          onMessage?.(message);
        }
      });
    },
  };
}
