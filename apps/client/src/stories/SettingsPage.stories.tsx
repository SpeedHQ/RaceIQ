import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { Settings } from "@raceiq/settings/ui";
import { ResponsiveWorkspace } from "../components/ResponsiveWorkspace";
import { SignedInPage } from "./fixtures/signed-in-page";

const createAnswers = () => ({
  "GET /api/settings": { ...DEFAULT_DISPLAY_SETTINGS, udpPort: 5301 },
  "PUT /api/settings": { ok: true },
  "GET /api/wheels": [{ id: "simple", name: "Simple", src: "/wheels/Simple.svg" }],
});

function SettingsPageStory({ section, width }: { section?: string; width?: number }) {
  return (
    <SignedInPage createAnswers={createAnswers}>
      <main className="h-screen bg-app-bg text-app-text" style={{ width }}>
        <ResponsiveWorkspace><Settings section={section} /></ResponsiveWorkspace>
      </main>
    </SignedInPage>
  );
}

const meta = {
  title: "App/Settings",
  component: SettingsPageStory,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof SettingsPageStory>;

export default meta;
type Story = StoryObj<typeof meta>;

export const General: Story = { args: { section: "general" } };
export const Units: Story = { args: { section: "speed" } };

/** Below 1000px the list sits above the section and Related is left out. */
export const Narrow: Story = { args: { section: "wheel", width: 900 } };

export const PhoneList: Story = { args: { width: 390 } };
export const PhoneSection: Story = { args: { section: "sound", width: 390 } };
