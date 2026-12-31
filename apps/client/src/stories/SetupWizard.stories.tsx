import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { useEffect } from "react";
import { expect } from "storybook/test";
import { DEFAULT_DISPLAY_SETTINGS, telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { OnboardingModal } from "@raceiq/settings/ui";
import { featureFlags, setFeatureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import type { GamePackStatus, VersionInfo } from "@raceiq/shared/platform/runtime/version-info";
import { SignedInPage } from "./fixtures/signed-in-page";

const VOICES = [
  { voiceId: "amy", displayName: "Amy", source: "pack", gender: "female" },
  { voiceId: "joe", displayName: "Joe", source: "pack", gender: "male" },
];

const VOICE_PACK_READY = {
  "GET /api/live-engineer/voice-pack": { state: "ready", installedVersion: "3", requiredVersion: "3", installing: false },
  "GET /api/live-engineer/voices": { language: "en", selectedVoiceId: "amy", voices: VOICES },
};

const VOICE_PACK_MISSING = {
  "GET /api/live-engineer/voice-pack": { state: "download-required", installedVersion: null, requiredVersion: "3", installing: false },
  "GET /api/live-engineer/voices": { language: "en", selectedVoiceId: null, voices: [] },
};

interface WizardStoryProps {
  step: number;
  /** Radio switches on and the voice pack installed. */
  radioReady?: boolean;
  /** Telemetry arrives from a game. */
  connected?: boolean;
  /** Setup was finished in an older version. */
  returning?: boolean;
  packs?: GamePackStatus[];
}

const NO_PACKS: GamePackStatus[] = [];

function WizardStory({ step, radioReady = false, connected = false, returning = false, packs = NO_PACKS }: WizardStoryProps) {
  useEffect(() => {
    const flags = featureFlags();
    const { udpPps, lastUdpAt, versionInfo } = telemetryStore.state;
    setFeatureFlags({ ...flags, liveSpotterEngineer: true });
    telemetryStore.setState((state) => ({ ...state, udpPps: connected ? 60 : 0, lastUdpAt: connected ? 1 : 0, versionInfo: { current: "1.0.0", packs } as unknown as VersionInfo }));
    return () => {
      setFeatureFlags(flags);
      telemetryStore.setState((state) => ({ ...state, udpPps, lastUdpAt, versionInfo }));
    };
  }, [connected, packs]);
  return (
    <SignedInPage
      auth={{ setupDue: returning }}
      createAnswers={() => ({
        "GET /api/settings": { ...DEFAULT_DISPLAY_SETTINGS, radioRaceEngineerEnabled: radioReady, radioSpotterEnabled: radioReady },
        ...(radioReady ? VOICE_PACK_READY : VOICE_PACK_MISSING),
      })}
    >
      <OnboardingModal initialStep={step} />
    </SignedInPage>
  );
}

const meta = {
  component: WizardStory,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof WizardStory>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Without the 3D scene the page still shows everything needed to start. */
export const Welcome: Story = { args: { step: 0 } };

export const ReturningDriver: Story = { args: { step: 0, returning: true } };

export const GamesDownloading: Story = {
  args: {
    step: 5,
    packs: [
      { gameId: "lmu", state: "downloading", progress: { receivedBytes: 42, totalBytes: 100 }, error: null, usingOlderVersion: false },
      { gameId: "acc", state: "queued", progress: null, error: null, usingOlderVersion: false },
    ],
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Le Mans Ultimate: 42%")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Next" })).toBeEnabled();
  },
};

export const RaceEngineerOff: Story = {
  args: { step: 7 },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("button", { name: "Skip for now" })).toBeEnabled();
    await expect(canvas.getByRole("combobox", { name: "Voice" })).toBeDisabled();
  },
};

export const RaceEngineerReady: Story = {
  args: { step: 7, radioReady: true },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Amy, Spotter")).toBeVisible();
    await expect(canvas.getByRole("combobox", { name: "Voice" })).toBeEnabled();
  },
};

/** Picking a game shows its setup while nothing arrives. */
export const FinishWaiting: Story = {
  args: { step: 11 },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Le Mans Ultimate" }));
    await expect(canvas.getByRole("heading", { name: "Le Mans Ultimate" })).toBeVisible();
  },
};

export const FinishConnected: Story = {
  args: { step: 11, connected: true },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Receiving telemetry!")).toBeVisible();
  },
};
