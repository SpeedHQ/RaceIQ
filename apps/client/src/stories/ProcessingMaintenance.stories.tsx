import type { Meta, StoryObj } from "@storybook/react";
import { useEffect } from "react";
import { ProcessingMaintenance } from "../components/ProcessingMaintenance";
import { telemetryStore, type TelemetryState } from "@raceiq/client-platform/stores/telemetry";

type StoryState = {
  lapStale: number | null;
  lapReprocess: TelemetryState["reprocessProgress"];
};

function MaintenanceStory({ state }: { state: StoryState }) {
  useEffect(() => {
    const store = telemetryStore.get();
    telemetryStore.actions.setStaleLapDetection(state.lapStale == null ? null : { sessionCount: state.lapStale, currentVersion: "lapdetector-v3" });
    telemetryStore.actions.setReprocessProgress(state.lapReprocess);
    return () => {
      telemetryStore.actions.setStaleLapDetection(null);
      telemetryStore.actions.setReprocessProgress(null);
    };
  }, [state]);

  return (
    <main className="min-h-screen bg-app-bg p-8 text-app-text">
      <div className="mx-auto max-w-2xl">
        <h1 className="mb-1 text-lg font-semibold">Processing maintenance</h1>
        <p className="mb-5 text-sm text-app-text-muted">Versioned processing status and rerun controls.</p>
        <ProcessingMaintenance />
      </div>
    </main>
  );
}

const meta = {
  title: "Settings/Processing Maintenance",
  component: MaintenanceStory,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof MaintenanceStory>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Current: Story = {
  args: { state: { lapStale: null, lapReprocess: null } },
};

export const RerunAvailable: Story = {
  args: { state: { lapStale: 4, lapReprocess: null } },
};

export const Running: Story = {
  args: { state: { lapStale: 4, lapReprocess: { done: 2, total: 4, failed: 0 } } },
};

export const Complete: Story = {
  args: { state: { lapStale: null, lapReprocess: { done: 4, total: 4, failed: 0 } } },
};

export const RetryAfterError: Story = {
  args: {
    state: { lapStale: 4, lapReprocess: { done: 4, total: 4, failed: 4 } },
  },
};
