import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect, fn, screen } from "storybook/test";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import type { RecordingLayoutMigrationStatus } from "@raceiq/settings/contracts";
import { RecordingLayoutMigration } from "@raceiq/settings/ui";
import { SignedInPage, type StoryAnswers } from "./fixtures/signed-in-page";

const LAYOUT = "/api/storage/layout-migration";

function layout(progress: Partial<RecordingLayoutMigrationStatus["progress"]> = {}, extra: Partial<RecordingLayoutMigrationStatus> = {}): RecordingLayoutMigrationStatus {
  return {
    directory: "C:/RaceIQ/sessions", destinationDirectory: null, fileCount: 128, sessionCount: 41, ...extra,
    progress: { status: "idle", phase: null, done: 0, total: 0, migrated: 0, failed: 0, error: null, ...progress },
  };
}

function finishesOnSecondCheck(): StoryAnswers {
  let checks = 0;
  const running = layout({ status: "running", phase: "organizing", done: 127, total: 128 });
  return { [`GET ${LAYOUT}`]: () => ++checks === 1 ? running : layout({ status: "success", migrated: 128 }, { fileCount: 0 }) };
}

function MigrationStory({ compact, onSuccessDismissed, createAnswers }: { compact?: boolean; onSuccessDismissed: () => void; createAnswers: () => StoryAnswers }) {
  return (
    <SignedInPage createAnswers={() => ({ "GET /api/settings": DEFAULT_DISPLAY_SETTINGS, ...createAnswers() })}>
      <main className="min-h-screen bg-app-bg p-8 text-app-text">
        <RecordingLayoutMigration compact={compact} onSuccessDismissed={onSuccessDismissed} />
      </main>
    </SignedInPage>
  );
}

const meta = {
  component: MigrationStory,
  parameters: { layout: "fullscreen" },
  args: { onSuccessDismissed: fn(), createAnswers: () => ({ [`GET ${LAYOUT}`]: layout() }) },
} satisfies Meta<typeof MigrationStory>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Older recordings were found: the driver can keep the folder, move them or decide later. */
export const RecordingsFound: Story = {};

export const NewFolder: Story = {
  play: async ({ userEvent }) => {
    await userEvent.click(await screen.findByRole("radio", { name: "Choose a new folder" }));
    const folder = screen.getByRole("textbox", { name: "Folder path" });
    await userEvent.clear(folder);
    await userEvent.type(folder, "D:/Laps");
    await expect(screen.getByRole("button", { name: "Organize and move recordings" })).toBeEnabled();
  },
};

export const StartRefused: Story = {
  args: {
    createAnswers: () => ({ [`GET ${LAYOUT}`]: layout(), [`POST ${LAYOUT}`]: () => Response.json({ code: "RECORDING_ACTIVE" }, { status: 409 }) }),
  },
  play: async ({ userEvent }) => {
    await userEvent.click(await screen.findByRole("button", { name: "Organize files" }));
    await expect(await screen.findByRole("alert")).toHaveTextContent("Another storage operation is running.");
  },
};

/** While it runs the dialog moves to the corner, so the driver can keep using the app. */
export const Running: Story = {
  args: { createAnswers: () => ({ [`GET ${LAYOUT}`]: layout({ status: "running", phase: "organizing", done: 48, total: 128 }) }) },
};

export const Finished: Story = {
  args: { createAnswers: finishesOnSecondCheck },
  play: async ({ args, userEvent }) => {
    await screen.findByText("Organized 128 files.", {}, { timeout: 5000 });
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await expect(args.onSuccessDismissed).toHaveBeenCalledTimes(1);
  },
};

export const PartlyFailed: Story = {
  args: { createAnswers: () => ({ [`GET ${LAYOUT}`]: layout({ status: "partial", migrated: 125, failed: 3 }, { destinationDirectory: "D:/Laps", fileCount: 3, sessionCount: 1 }) }) },
};

export const SettingsSection: Story = { args: { compact: true } };

export const SettingsSectionCheckFailed: Story = {
  args: { compact: true, createAnswers: () => ({ [`GET ${LAYOUT}`]: () => Response.json({ error: "down" }, { status: 503 }) }) },
};
