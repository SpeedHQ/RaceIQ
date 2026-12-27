import { useCallback } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReplayPanelLayout } from "@raceiq/shared/platform/runtime/display-settings";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { client } from "../rpc/platform-client";
import type { DisplaySettings } from "@raceiq/shared/platform/runtime/display-settings";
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

export function useSaveSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (settings: any) => {
      const res = await client.api.settings.$put({ json: settings });
      if (!res.ok) {
        const body = await res.json().catch(() => null) as { error?: unknown; code?: unknown } | null;
        const recovery = localizeChatGptRecovery(body);
        const message = typeof body?.error === "string" && body.error !== body.code ? body.error : res.statusText;
        throw new Error(recovery ?? message);
      }
      return settings;
    },
    onSuccess: (savedSettings) => {
      qc.setQueryData(queryKeys.settings, (current: DisplaySettings | undefined) => ({ ...(current ?? DEFAULT_DISPLAY_SETTINGS), ...savedSettings }));
      void qc.invalidateQueries({ queryKey: queryKeys.settings });
    },
  });
}

/** Server-persisted desktop panel layout for one workspace key. */
export function usePanelLayout(key: string) {
  const qc = useQueryClient();
  const { displaySettings, settingsLoaded } = useSettings();
  const save = useCallback((layout: ReplayPanelLayout) => {
    qc.setQueryData(queryKeys.settings, (current: DisplaySettings | undefined) => current && { ...current, panelLayouts: { ...current.panelLayouts, [key]: layout } });
    // keepalive lets the final drag or drop save finish when the page reloads right after it.
    void client.api.settings["panel-layouts"][":key"].$put({ param: { key }, json: layout }, { init: { keepalive: true } })
      .then((res) => { if (!res.ok) console.warn(`[Settings] Panel layout ${key} not saved: ${res.status}`); })
      .catch((error: unknown) => console.warn(`[Settings] Panel layout ${key} not saved`, error));
  }, [qc, key]);
  return { layout: displaySettings.panelLayouts?.[key], loaded: settingsLoaded, save };
}
