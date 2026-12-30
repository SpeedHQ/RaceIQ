import { useState, type ReactNode } from "react";
import type { Meta, StoryObj } from "@storybook/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { getAllGames } from "@raceiq/shared/games/registry";
import { PitTimeFallbackControls, RecordingRetentionControls, TireThresholdControls } from "@raceiq/settings/ui";
import type { DisplaySettings } from "@raceiq/shared/platform/runtime/display-settings";
import { m } from "@raceiq/client-platform/messages";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";

type SaveMode = "succeeds" | "fails" | "pending";

type StoredSettings = (gameId: string) => Partial<DisplaySettings>;

function storedSettings(settings?: StoredSettings): DisplaySettings {
  return { ...DEFAULT_DISPLAY_SETTINGS, ...settings?.(getAllGames()[0]!.id) };
}

function Scenario({ settings, loaded = true, children }: { settings?: StoredSettings; loaded?: boolean; children: ReactNode }) {
  const [queryClient] = useState(() => {
    const client = new QueryClient();
    if (loaded) client.setQueryData(queryKeys.settings, storedSettings(settings));
    return client;
  });
  return <QueryClientProvider client={queryClient}>
    <main className="h-screen overflow-y-auto bg-app-bg p-8 text-app-text">{children}</main>
  </QueryClientProvider>;
}

/** Answers `/api/settings` for one story and returns the function that restores the browser's fetch. */
function serveSettings({ settings, loaded = true, saveMode = "succeeds" }: { settings?: StoredSettings; loaded?: boolean; saveMode?: SaveMode }) {
  const browserFetch = window.fetch;
  let current = storedSettings(settings);
  const saveSettings = async (request: Request) => {
    if (saveMode === "pending") return new Promise<Response>(() => undefined);
    if (saveMode === "fails") return Response.json({ error: "Save failed" }, { status: 500 });
    current = { ...current, ...await request.json() as Partial<DisplaySettings> };
    return Response.json(current);
  };
  const fetchSettings = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (new URL(request.url).pathname !== "/api/settings") return browserFetch(input, init);
    if (request.method === "GET") return loaded ? Response.json(current) : new Promise<Response>(() => undefined);
    return saveSettings(request);
  };
  window.fetch = Object.assign(fetchSettings, { preconnect: browserFetch.preconnect });
  return () => { window.fetch = browserFetch; };
}

const CONTROLS = { tire: TireThresholdControls, pit: PitTimeFallbackControls, retention: RecordingRetentionControls } as const;
type ControlName = keyof typeof CONTROLS;

function StrategySettingsStory({ control, settings, loaded }: {
  control: ControlName;
  settings?: StoredSettings;
  loaded?: boolean;
  saveMode?: SaveMode;
}) {
  const Control = CONTROLS[control];
  return <Scenario settings={settings} loaded={loaded}>
    <Control />
  </Scenario>;
}

const savedThresholds = (gameId: string): Partial<DisplaySettings> => ({
  tireThresholdOverrides: { [gameId]: { default: { cliffPct: 62, deadPct: 18 } } } as DisplaySettings["tireThresholdOverrides"],
});

const savedPitFallbacks: Partial<DisplaySettings> = {
  pitLaneLossSeconds: 21.5,
  pitServiceBaseSeconds: 2.4,
  pitFuelSecondsPerUnit: 0.35,
  pitTyreChangeSeconds: 9.5,
  pitEnergySecondsPerFraction: 12,
  pitRepairSeconds: 30,
};

async function setNumber(canvasElement: HTMLElement, label: string, value: string) {
  const input = await within(canvasElement).findByLabelText(label);
  await userEvent.clear(input);
  if (value) await userEvent.type(input, value);
}

async function enterThresholds(canvasElement: HTMLElement, cliff: string, dead: string) {
  await setNumber(canvasElement, m.threshold_cliff_label(), cliff);
  await setNumber(canvasElement, m.threshold_dead_label(), dead);
}

const meta = {
  title: "Settings/Strategy Controls",
  component: StrategySettingsStory,
  parameters: { layout: "fullscreen" },
  beforeEach: ({ args }) => serveSettings(args),
} satisfies Meta<typeof StrategySettingsStory>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Tire thresholds with no saved override: effective defaults shown, save disabled until edited. */
export const TireThresholdsDefaults: Story = {
  args: { control: "tire" },
};

/** Tire thresholds loaded from a saved override: custom cliff/dead values, reset enabled. */
export const TireThresholdsSavedOverride: Story = {
  args: { control: "tire", settings: savedThresholds },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByLabelText(m.threshold_cliff_label())).toHaveValue(62);
    await expect(await canvas.findByLabelText(m.threshold_dead_label())).toHaveValue(18);
    await expect(canvas.getByRole("button", { name: m.threshold_reset() })).toBeEnabled();
  },
};

/** Dead threshold at or above cliff: validation alert shown and save disabled. */
export const TireThresholdsInvalid: Story = {
  args: { control: "tire" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await enterThresholds(canvasElement, "10", "50");
    await expect(await canvas.findByText(m.threshold_validation_error())).toBeVisible();
    await expect(canvas.getByRole("button", { name: m.common_save() })).toBeDisabled();
  },
};

/** Valid thresholds whose save request rejects: failure alert shown. */
export const TireThresholdsSaveFailed: Story = {
  args: { control: "tire", saveMode: "fails" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await enterThresholds(canvasElement, "55", "12");
    await userEvent.click(canvas.getByRole("button", { name: m.common_save() }));
    await expect(await canvas.findByText(m.threshold_save_failed())).toBeVisible();
  },
};

/** Valid thresholds saved: confirmation status shown and reset becomes available. */
export const TireThresholdsSaved: Story = {
  args: { control: "tire" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await enterThresholds(canvasElement, "55", "12");
    await userEvent.click(canvas.getByRole("button", { name: m.common_save() }));
    await expect(await canvas.findByText(m.threshold_saved())).toBeVisible();
    await waitFor(() => expect(canvas.getByRole("button", { name: m.threshold_reset() })).toBeEnabled());
  },
};

/** Custom compound typed and added: it becomes the selected compound with default thresholds. */
export const TireThresholdsCustomCompound: Story = {
  args: { control: "tire" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(await canvas.findByLabelText(m.threshold_custom_compound_label()), "Prototype");
    await userEvent.click(canvas.getByRole("button", { name: m.threshold_add_compound() }));
    await expect(canvas.getByLabelText(m.threshold_compound_label())).toHaveValue("prototype");
  },
};

/** Settings still loading: every tire threshold control locked. */
export const TireThresholdsLoading: Story = {
  args: { control: "tire", loaded: false },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByLabelText(m.threshold_cliff_label())).toBeDisabled();
    await expect(canvas.getByLabelText(m.threshold_game_label())).toBeDisabled();
    await expect(canvas.getByRole("button", { name: m.common_save() })).toBeDisabled();
  },
};

/** Pit time fallbacks with nothing saved: empty fields, save disabled. */
export const PitFallbacksDefaults: Story = {
  args: { control: "pit" },
};

/** Pit time fallbacks loaded from saved values. */
export const PitFallbacksSaved: Story = {
  args: { control: "pit", settings: () => savedPitFallbacks },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByLabelText(m.pit_fallback_lane_loss())).toHaveValue("21.5");
  },
};

/** Non-numeric pit input: validation alert shown and save disabled. */
export const PitFallbacksInvalid: Story = {
  args: { control: "pit" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(await canvas.findByLabelText(m.pit_fallback_lane_loss()), "abc");
    await expect(await canvas.findByText(m.pit_fallback_invalid())).toBeVisible();
    await expect(canvas.getByRole("button", { name: m.pit_fallback_save() })).toBeDisabled();
  },
};

async function savePitFallback(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  await userEvent.type(await canvas.findByLabelText(m.pit_fallback_lane_loss()), "20");
  await userEvent.click(canvas.getByRole("button", { name: m.pit_fallback_save() }));
  return canvas;
}

/** Save request in flight: fields locked and button shows the saving label. */
export const PitFallbacksSaving: Story = {
  args: { control: "pit", saveMode: "pending" },
  play: async ({ canvasElement }) => {
    const canvas = await savePitFallback(canvasElement);
    await expect(await canvas.findByRole("button", { name: m.common_saving() })).toBeDisabled();
    await expect(canvas.getByLabelText(m.pit_fallback_lane_loss())).toBeDisabled();
  },
};

/** Valid pit input whose save request rejects: failure alert shown. */
export const PitFallbacksSaveFailed: Story = {
  args: { control: "pit", saveMode: "fails" },
  play: async ({ canvasElement }) => {
    const canvas = await savePitFallback(canvasElement);
    await expect(await canvas.findByText(m.pit_fallback_save_failed())).toBeVisible();
  },
};

/** Valid pit input saved: confirmation status shown. */
export const PitFallbacksSavedSuccess: Story = {
  args: { control: "pit" },
  play: async ({ canvasElement }) => {
    const canvas = await savePitFallback(canvasElement);
    await expect(await canvas.findByText(m.pit_fallback_saved())).toBeVisible();
  },
};

/** Settings still loading: every pit fallback field locked. */
export const PitFallbacksLoading: Story = {
  args: { control: "pit", loaded: false },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByLabelText(m.pit_fallback_lane_loss())).toBeDisabled();
    await expect(canvas.getByRole("button", { name: m.pit_fallback_save() })).toBeDisabled();
  },
};

/** Recording retention with nothing turned on. */
export const RetentionDefaults: Story = {
  args: { control: "retention" },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByRole("switch", { name: m.storage_auto_opponent_removal_label() })).not.toBeChecked();
  },
};

/** Opponent data removed after a week, saved. */
export const RetentionOpponentRemoval: Story = {
  args: { control: "retention", settings: () => ({ opponentRemovalEnabled: true, opponentRemovalAgeDays: 7 }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("switch", { name: m.storage_auto_opponent_removal_label() })).toBeChecked();
    await expect(canvas.getByLabelText(m.storage_remove_opponents_after())).toHaveValue("7");
  },
};

/** Deletion scheduled before downsampling: alert shown and save disabled. */
export const RetentionInvalid: Story = {
  args: { control: "retention", settings: () => ({ sessionDownsampleEnabled: true, sessionDownsampleAgeDays: 90, sessionCleanupEnabled: true, sessionCleanupAgeDays: 30 }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(m.storage_retention_policy_error())).toBeVisible();
    await expect(canvas.getByRole("button", { name: m.common_save() })).toBeDisabled();
  },
};
