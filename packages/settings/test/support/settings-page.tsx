import { controlLabels, renderWithQueries, testQueryClient } from "@raceiq/test-dom";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import type { ReactElement } from "react";

/** Settings that a save changes, as the server keeps them. */
export function savedSettings(initial: Record<string, unknown> = {}) {
  const settings: Record<string, unknown> = { ...DEFAULT_DISPLAY_SETTINGS, ...initial };
  return {
    settings,
    routes: {
      "GET /api/settings": () => ({ ...settings }),
      "PUT /api/settings": (call: { body: object }) => {
        Object.assign(settings, call.body);
        return { ok: true };
      },
    },
  };
}

export function renderSettings(ui: ReactElement, settings: Record<string, unknown> = {}, seed: (client: ReturnType<typeof testQueryClient>) => void = () => {}) {
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, { ...DEFAULT_DISPLAY_SETTINGS, ...settings });
  seed(queryClient);
  return renderWithQueries(<ControlLabelsProvider labels={controlLabels}>{ui}</ControlLabelsProvider>, queryClient);
}
