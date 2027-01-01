import { useCallback } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReplayPanelLayout } from "@raceiq/shared/platform/runtime/display-settings";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { client } from "../rpc/platform-client";
import type { DisplaySettings } from "@raceiq/shared/platform/runtime/display-settings";
import type { ScreenStandingsGame, ScreenStandingsGameSettings } from "@raceiq/shared/telemetry/live/screen-standings";
import { DEFAULT_DISPLAY_SETTINGS } from "../stores/telemetry";
import { localizeChatGptRecovery } from "../settings/chatgpt-recovery";
import { queryKeys } from "../query/query-keys";

export function useSettings({ enabled = true }: { enabled?: boolean } = {}) {
  const { data: displaySettings = DEFAULT_DISPLAY_SETTINGS, isSuccess } = useQuery({
    queryKey: queryKeys.settings,
    enabled,
    queryFn: async () => {
      const res = await client.api.settings.$get();
      if (!res.ok) throw new Error(res.statusText);
      return res.json();
    },
    staleTime: 1000 * 60 * 30,
    gcTime: 1000 * 60 * 60,
    refetchOnMount: false,
    refetchOnWindowFocus: true,
  });
  return { displaySettings, settingsLoaded: isSuccess };
}

export type ScreenStandingsSettingsUpdate = Partial<Record<ScreenStandingsGame, Partial<ScreenStandingsGameSettings>>>;
type SavedSettings = Partial<Omit<DisplaySettings, "screenStandings">> & { screenStandings?: ScreenStandingsSettingsUpdate };

/** Merges a save like the server, which keeps the standings settings that were not sent. */
export function mergeSavedSettings(current: DisplaySettings, { screenStandings, ...saved }: SavedSettings): DisplaySettings {
  const merged = { ...current, ...saved };
  if (!screenStandings) return merged;
  return {
    ...merged,
    screenStandings: {
      "fm-2023": { ...current.screenStandings["fm-2023"], ...screenStandings["fm-2023"] },
      "ac-evo": { ...current.screenStandings["ac-evo"], ...screenStandings["ac-evo"] },
    },
  };
}

export function useSaveSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (settings: any) => {
      const res = await client.api.settings.$put({ json: settings });
      if (!res.ok) {
        const body = await res.json().catch(() => null) as { error?: unknown; code?: unknown } | null;
        const recovery = localizeChatGptRecovery(body);
        const message = typeof body?.error === "string" && body.error !== body.code ? body.error : res.statusText;
        throw Object.assign(new Error(recovery ?? message), { code: body?.code });
      }
      return settings;
    },
    onSuccess: (savedSettings) => {
      qc.setQueryData(queryKeys.settings, (current: DisplaySettings | undefined) => mergeSavedSettings(current ?? DEFAULT_DISPLAY_SETTINGS, savedSettings));
      void qc.invalidateQueries({ queryKey: queryKeys.settings });
    },
  });
}

/** Layouts waiting for the previous save of the same key to finish; `null` marks a save in flight with nothing queued. */
const queuedPanelLayouts = new Map<string, ReplayPanelLayout | null>();

// One save per key at a time, newest layout wins: keepalive requests share a 64 KB per-page byte quota,
// so a burst of resize keystrokes would otherwise fail outright, and parallel saves could land out of order.
function putPanelLayout(key: string, layout: ReplayPanelLayout) {
  if (queuedPanelLayouts.has(key)) {
    queuedPanelLayouts.set(key, layout);
    return;
  }
  queuedPanelLayouts.set(key, null);
  // keepalive lets the final drag or drop save finish when the page reloads right after it.
  void client.api.settings["panel-layouts"][":key"].$put({ param: { key }, json: layout }, { init: { keepalive: true } })
    .then(async (res) => {
      // A keepalive request holds its quota until its response body is read.
      await res.body?.cancel();
      if (!res.ok) console.warn(`[Settings] Panel layout ${key} not saved: ${res.status}`);
    })
    .catch((error: unknown) => console.warn(`[Settings] Panel layout ${key} not saved`, error))
    .finally(() => {
      const next = queuedPanelLayouts.get(key);
      queuedPanelLayouts.delete(key);
      if (next) putPanelLayout(key, next);
    });
}

/** Server-persisted desktop panel layout for one workspace key. */
export function usePanelLayout(key: string) {
  const qc = useQueryClient();
  const { displaySettings, settingsLoaded } = useSettings();
  const save = useCallback((layout: ReplayPanelLayout) => {
    qc.setQueryData(queryKeys.settings, (current: DisplaySettings | undefined) => current && { ...current, panelLayouts: { ...current.panelLayouts, [key]: layout } });
    putPanelLayout(key, layout);
  }, [qc, key]);
  return { layout: displaySettings.panelLayouts?.[key], loaded: settingsLoaded, save };
}
