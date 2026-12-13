import type { Meta, StoryObj } from "@storybook/react";
import { useEffect } from "react";
import { ProcessingMaintenance } from "../components/ProcessingMaintenance";
import { telemetryStore, type TelemetryState } from "../stores/telemetry";

type StoryState = {
  lapStale: number | null;
  lapReprocess: TelemetryState["reprocessProgress"];
  raceStale: number | null;
  raceProgress: { done: number; total: number } | null;
  raceError: string | null;
};

function MaintenanceStory({ state }: { state: StoryState }) {
  useEffect(() => {
    const store = telemetryStore.get();
    telemetryStore.actions.setStaleLapDetection(state.lapStale == null ? null : { sessionCount: state.lapStale, currentVersion: "lapdetector-v3" });
    telemetryStore.actions.setReprocessProgress(state.lapReprocess);
    telemetryStore.actions.setStaleRaceResults(state.raceStale == null ? null : { sessionCount: state.raceStale, currentVersion: "race-result-v2" });
    telemetryStore.actions.setRaceResultReprocessProgress(state.raceProgress);
    telemetryStore.actions.setRaceResultReprocessError(state.raceError);
    return () => {
      telemetryStore.actions.setStaleLapDetection(null);
      telemetryStore.actions.setReprocessProgress(null);
      telemetryStore.actions.setStaleRaceResults(null);
      telemetryStore.actions.setRaceResultReprocessProgress(null);
      telemetryStore.actions.setRaceResultReprocessError(null);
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
  args: { state: { lapStale: null, lapReprocess: null, raceStale: null, raceProgress: null, raceError: null } },
};

export const RerunAvailable: Story = {
  args: { state: { lapStale: 4, lapReprocess: null, raceStale: 2, raceProgress: null, raceError: null } },
};

export const Running: Story = {
  args: { state: { lapStale: 4, lapReprocess: { done: 2, total: 4, failed: 0 }, raceStale: 2, raceProgress: { done: 1, total: 2 }, raceError: null } },
};

export const Complete: Story = {
  args: { state: { lapStale: null, lapReprocess: { done: 4, total: 4, failed: 0 }, raceStale: null, raceProgress: { done: 2, total: 2 }, raceError: null } },
};

export const RetryAfterError: Story = {
  args: {
    state: { lapStale: 4, lapReprocess: { done: 4, total: 4, failed: 4 }, raceStale: 2, raceProgress: null, raceError: "reconciliation failed" },
  },
};
