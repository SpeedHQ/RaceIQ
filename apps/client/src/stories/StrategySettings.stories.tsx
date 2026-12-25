import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import type { Meta, StoryObj } from "@storybook/react";
import { QueryClient, QueryClientProvider, useMutation } from "@tanstack/react-query";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { getAllGames } from "@raceiq/shared/games/registry";
import { PitTimeFallbackControls, SettingsProvider, TireThresholdControls } from "@raceiq/settings/ui";
import type { SettingsHost } from "@raceiq/settings/contracts";
import type { DisplaySettings } from "@raceiq/shared/platform/runtime/display-settings";
import { Button } from "@raceiq/client-ui/button";
import { Input } from "@raceiq/client-ui/input";
import { Label } from "@raceiq/client-ui/label";
import { m } from "@raceiq/client-platform/messages";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";

type SaveMode = "succeeds" | "fails" | "pending";

interface ScenarioState {
  settings: DisplaySettings;
  loaded: boolean;
  saveMode: SaveMode;
  persist(patch: Record<string, unknown>): void;
}

const ScenarioContext = createContext<ScenarioState | null>(null);

function useScenario(): ScenarioState {
  const scenario = useContext(ScenarioContext);
  if (!scenario) throw new Error("Scenario required");
  return scenario;
}

type StoryHostMembers = Pick<SettingsHost, "m" | "Button" | "Input" | "Label" | "useSettings" | "useSaveSettings">;

/** The controls only reach these members; the rest of the app host pulls in RPC types storybook does not build. */
const storyHostMembers: StoryHostMembers = {
  m,
  Button,
  Input,
  Label,
  useSettings: () => {
    const { settings, loaded } = useScenario();
    return { displaySettings: settings, settingsLoaded: loaded };
  },
  useSaveSettings: () => {
    const { saveMode, persist } = useScenario();
    return useMutation({
      mutationFn: async (patch: Record<string, unknown>) => {
        if (saveMode === "pending") return new Promise<Record<string, unknown>>(() => undefined);
        if (saveMode === "fails") throw new Error("Save failed");
        persist(patch);
        return patch;
      },
    });
  },
};
const storyHost = storyHostMembers as SettingsHost;

function Scenario({ settings, loaded = true, saveMode = "succeeds", children }: {
  settings?: (gameId: string) => Partial<DisplaySettings>;
  loaded?: boolean;
  saveMode?: SaveMode;
  children: ReactNode;
}) {
  const [queryClient] = useState(() => new QueryClient());
  const firstGameId = getAllGames()[0]!.id;
  const [current, setCurrent] = useState<DisplaySettings>(() => ({ ...DEFAULT_DISPLAY_SETTINGS, ...settings?.(firstGameId) }));
  const scenario = useMemo<ScenarioState>(() => ({
    settings: current,
    loaded,
    saveMode,
    persist: (patch) => setCurrent((previous) => ({ ...previous, ...patch })),
  }), [current, loaded, saveMode]);
  return <QueryClientProvider client={queryClient}>
    <ScenarioContext.Provider value={scenario}>
      <SettingsProvider host={storyHost}>
        <main className="h-screen overflow-y-auto bg-app-bg p-8 text-app-text">{children}</main>
      </SettingsProvider>
    </ScenarioContext.Provider>
  </QueryClientProvider>;
}

type ControlName = "tire" | "pit";

function StrategySettingsStory({ control, settings, loaded, saveMode }: {
  control: ControlName;
  settings?: (gameId: string) => Partial<DisplaySettings>;
  loaded?: boolean;
  saveMode?: SaveMode;
}) {
  return <Scenario settings={settings} loaded={loaded} saveMode={saveMode}>
    {control === "tire" ? <TireThresholdControls /> : <PitTimeFallbackControls />}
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

/** Save request in flight: fields locked and button shows the saving label. */
export const PitFallbacksSaving: Story = {
  args: { control: "pit", saveMode: "pending" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(await canvas.findByLabelText(m.pit_fallback_lane_loss()), "20");
    await userEvent.click(canvas.getByRole("button", { name: m.pit_fallback_save() }));
    await expect(await canvas.findByRole("button", { name: m.common_saving() })).toBeDisabled();
    await expect(canvas.getByLabelText(m.pit_fallback_lane_loss())).toBeDisabled();
  },
};

/** Valid pit input whose save request rejects: failure alert shown. */
export const PitFallbacksSaveFailed: Story = {
  args: { control: "pit", saveMode: "fails" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(await canvas.findByLabelText(m.pit_fallback_lane_loss()), "20");
    await userEvent.click(canvas.getByRole("button", { name: m.pit_fallback_save() }));
    await expect(await canvas.findByText(m.pit_fallback_save_failed())).toBeVisible();
  },
};

/** Valid pit input saved: confirmation status shown. */
export const PitFallbacksSavedSuccess: Story = {
  args: { control: "pit" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(await canvas.findByLabelText(m.pit_fallback_lane_loss()), "20");
    await userEvent.click(canvas.getByRole("button", { name: m.pit_fallback_save() }));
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
