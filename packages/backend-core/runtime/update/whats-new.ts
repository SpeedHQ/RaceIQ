import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";
import { APP_VERSION } from "@raceiq/shared/platform/runtime/app-version";
import type { ReleaseInfo } from "@raceiq/shared/platform/runtime/version-info";
import { fetchReleaseNotesSince } from "./check";
import { isNewer } from "./version";

interface WhatsNewOptions {
  file: string;
  version: string;
  fetchNotes: (previous: string | null, version: string) => Promise<ReleaseInfo[]>;
}

/** Offers the release notes after an update until the user closes them once. The file holds the last version whose notes were settled. */
export function createWhatsNew({ file, version, fetchNotes }: WhatsNewOptions) {
  let pending: { previous: string | null } | null = null;
  let notes: Promise<ReleaseInfo[]> | null = null;

  function dismiss(): void {
    pending = null;
    notes = null;
    try {
      writeFileSync(file, version);
    } catch (error) {
      console.warn("[Update] Could not record the last version:", error instanceof Error ? error.message : String(error));
    }
  }

  function readPrevious(): string | null | undefined {
    if (!existsSync(file)) return null;
    try {
      return readFileSync(file, "utf8").trim();
    } catch (error) {
      console.warn("[Update] Could not read the last version:", error instanceof Error ? error.message : String(error));
      return undefined;
    }
  }

  return {
    dismiss,
    start(setupComplete: boolean): void {
      const previous = readPrevious();
      if (previous === undefined || previous === version) return;
      // Versions before this file existed leave none behind, so only a finished setup tells an update from a new install.
      const updated = previous === null ? setupComplete : isNewer(version, previous);
      if (updated) pending = { previous };
      else dismiss();
    },
    async releases(): Promise<ReleaseInfo[]> {
      if (!pending) return [];
      notes ??= fetchNotes(pending.previous, version);
      try {
        return await notes;
      } catch (error) {
        console.warn("[Update] Release notes unavailable:", error instanceof Error ? error.message : String(error));
        notes = null;
        return [];
      }
    },
  };
}

export const whatsNew = createWhatsNew({ file: join(resolveDataDir(), ".last-version"), version: APP_VERSION, fetchNotes: fetchReleaseNotesSince });
