import { createStore, useSelector, type StoreActionMap } from "@tanstack/react-store";
import type { ReleaseInfo, VersionInfo } from "@raceiq/shared/platform/runtime/version-info";
import { m } from "@raceiq/client-platform/messages";
import { client } from "@raceiq/client-platform/rpc/platform-client";
import { telemetryStore, useTelemetryStore, type TelemetryState } from "@raceiq/client-platform/stores/telemetry";

const DISMISSED_KEY = "raceiq-dismissed-update";

export type UpdateStage = "available" | "link" | "managed" | "failed" | "downloading" | "finishing" | "restarting" | "complete";

export interface UpdateView {
  stage: UpdateStage;
  version: string;
  percent: number;
  error: string | null;
  url: string | null;
  releases: readonly Pick<ReleaseInfo, "version" | "notes" | "date">[];
  /** The native app downloads, installs and reopens RaceIQ by itself. */
  desktop: boolean;
  /** A session is running, so nothing may close RaceIQ. */
  live: boolean;
}

interface UpdateState {
  error: string | null;
  dismissedVersion: string | null;
  /** Set when the driver opened the card: whether a session was live then. The card closes when that changes. */
  openedLive: boolean | null;
}

interface UpdateActions extends StoreActionMap {
  open: (live: boolean) => void;
  dismiss: (version: string) => void;
  setError: (error: string | null) => void;
}

function readDismissedVersion(): string | null {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? "null");
    return typeof stored === "string" ? stored : null;
  } catch {
    return null;
  }
}

export const updateStore = createStore<UpdateState, UpdateActions>({ error: null, dismissedVersion: readDismissedVersion(), openedLive: null }, (store) => ({
  open: (openedLive) => store.setState((state) => ({ ...state, openedLive })),
  dismiss: (dismissedVersion) => {
    localStorage.setItem(DISMISSED_KEY, JSON.stringify(dismissedVersion));
    store.setState((state) => ({ ...state, dismissedVersion, openedLive: null }));
  },
  setError: (error) => store.setState((state) => ({ ...state, error })),
}));

export async function installUpdate(): Promise<void> {
  updateStore.actions.setError(null);
  telemetryStore.actions.setUpdateProgress({ stage: "downloading", percent: 0 });
  try {
    const response = await client.api.update.apply.$post();
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      throw new Error(body?.error ?? `${m.update_failed_status()} (${response.status})`);
    }
  } catch (error: unknown) {
    updateStore.actions.setError(error instanceof Error ? error.message : m.update_failed());
    telemetryStore.actions.setUpdateProgress(null);
  }
}

function updateStage(info: VersionInfo, progress: TelemetryState["updateProgress"], error: string | null): UpdateStage {
  if (progress) {
    if (progress.stage === "downloading") return "downloading";
    if (progress.stage === "installing") return "finishing";
    return progress.stage === "complete" && !info.desktop ? "complete" : "restarting";
  }
  if (info.updatesDisabled) return info.externalUpdateUrl ? "link" : "managed";
  return error === null ? "available" : "failed";
}

function newerReleases(info: VersionInfo, version: string): UpdateView["releases"] {
  if (info.desktop) return info.desktopRelease?.notes ? [{ version, notes: info.desktopRelease.notes, date: info.desktopRelease.date ?? "" }] : [];
  return info.fullReleaseNotes ? [{ version, notes: info.fullReleaseNotes, date: "" }] : info.newReleases;
}

const isLive = (state: TelemetryState) => state.isRaceOn || (state.serverStatus?.currentSession ?? null) !== null;

/** The one update state behind the corner card, the sidebar tile and Settings. Null when there is nothing newer. */
export function useUpdate(): UpdateView | null {
  const info = useTelemetryStore((state) => state.versionInfo);
  const announced = useTelemetryStore((state) => state.updateAvailable);
  const progress = useTelemetryStore((state) => state.updateProgress);
  const live = useTelemetryStore(isLive);
  const error = useSelector(updateStore, (state) => state.error);
  if (!info || !(progress || info.updateAvailable || announced)) return null;
  const version = info.latest ?? announced ?? info.current;
  return {
    stage: updateStage(info, progress, error),
    version,
    percent: progress?.percent ?? 0,
    error,
    url: info.externalUpdateUrl,
    releases: newerReleases(info, version),
    desktop: info.desktop,
    live,
  };
}

const CLOSING_STAGES: ReadonlySet<UpdateStage> = new Set(["finishing", "restarting", "complete"]);

/** RaceIQ is about to go away, so the card cannot be closed. */
export const isClosingStage = (stage: UpdateStage) => CLOSING_STAGES.has(stage);

/** Whether the corner card shows. It opens by itself once per version, and only while no session is live. */
export function useUpdateCardOpen(update: UpdateView | null, quiet: boolean): boolean {
  const { dismissedVersion, openedLive } = useSelector(updateStore, (state) => state);
  if (!update) return false;
  if (openedLive === update.live) return true;
  if (update.live) return false;
  if (isClosingStage(update.stage)) return true;
  return !quiet && update.stage !== "managed" && dismissedVersion !== update.version;
}
