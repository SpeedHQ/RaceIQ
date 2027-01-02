import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { useEffect, type ReactNode } from "react";
import { expect, screen } from "storybook/test";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { EngineerVoiceProvider, RadioDock } from "@raceiq/live-engineer/ui";
import { Settings } from "@raceiq/settings/ui";
import { featureFlags, setFeatureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { SignedInPage } from "./fixtures/signed-in-page";

const PACK = { language: "en", state: "ready", installedVersion: "3", requiredVersion: "3", latestVersion: "3", updateAvailable: false, lastChecked: null, updateError: null, installing: false, installedBytes: 90_000_000 };

const createAnswers = () => ({
  "GET /api/settings": { ...DEFAULT_DISPLAY_SETTINGS, radioRaceEngineerEnabled: true },
  "GET /api/ai-providers": [],
  "GET /api/ai-models": { _errors: {} },
  "GET /api/overlays/host": { talkKeyRegistered: null },
  "GET /api/live-engineer/engine": { state: "installed", version: "1" },
  "GET /api/live-engineer/tts": { state: "ready" },
  "GET /api/live-engineer/voice-pack": PACK,
  "GET /api/live-engineer/voice-packs": { latestVersion: "3", lastChecked: null, updateError: null, packs: [PACK], downloadSizes: { de: 90_000_000, fr: 90_000_000 }, download: null },
  "GET /api/live-engineer/voices": { language: "en", selectedVoiceId: "amy", voices: [{ voiceId: "amy", displayName: "Amy", source: "pack", gender: "female" }] },
});

function RaceEngineerStory({ children }: { children: ReactNode }) {
  useEffect(() => {
    const flags = featureFlags();
    setFeatureFlags({ ...flags, liveSpotterEngineer: true });
    return () => setFeatureFlags(flags);
  }, []);
  return <SignedInPage createAnswers={createAnswers}>
    <EngineerVoiceProvider><main className="h-screen bg-app-bg text-app-text">{children}</main></EngineerVoiceProvider>
  </SignedInPage>;
}

const meta = {
  component: RaceEngineerStory,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof RaceEngineerStory>;

export default meta;
type Story = StoryObj<typeof meta>;

export const SettingsPage: Story = {
  args: { children: <Settings section="live-engineer" /> },
  play: async () => {
    await expect(await screen.findByRole("switch", { name: "Talk by voice" })).not.toBeChecked();
  },
};

export const RadioPanel: Story = {
  args: { children: <RadioDock inline /> },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Radio" }));
    await expect(await screen.findByRole("switch", { name: "Talk by voice" })).not.toBeChecked();
  },
};
