import type { Meta, StoryObj } from "@storybook/tanstack-react";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, fn } from "storybook/test";
import { AnalyseLapHeader } from "../components/analyse/AnalyseLapHeader";
import { GameStoryScope } from "./GameStoryScope";

const lap = {
  id: 7, gameId: "fm-2023", sessionId: 3, lapNumber: 2, lapTime: 154.703, isValid: true, classification: null, createdAt: "2026-12-01T12:00:00Z",
  carId: "1", trackId: "2", processing: { state: "ready", stage: null, error: null }, tyreCompound: "hard",
} as LapMeta;

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
queryClient.setQueryData(["laps", "fm-2023"], [lap]);
queryClient.setQueryData(["motec-targets"], []);

const meta = {
  component: AnalyseLapHeader,
  args: {
    gameId: "fm-2023", sessionFocused: true, panelHeaderRef: null, dockActions: [], selectedTrack: "2", selectedCar: "1", selectedLapId: 7, selectedLap: lap,
    trackNames: { 2: "Fixture Ring" }, carNames: { 1: "Fixture car" }, tracks: [["2", 1]], carsForTrack: [["1", 1]], filteredLaps: [lap],
    hasTelemetry: true, hasF1Setup: false, availableTunes: [], tunePending: false, loading: false, processingLoading: false,
    exportingBin: false, importingBin: false, ownership: "mine",
    onBack: fn(), onRefreshProcessing: fn(), onTrackChange: fn(), onCarChange: fn(), onLapChange: fn(), onTuneChange: fn(), onViewTune: fn(), onShowSetup: fn(),
    onExport: fn(), onExportBin: fn(), onImportBin: fn(), onOwnershipChange: fn(), onDeleteLap: fn(), onNotesChange: fn(),
  },
  decorators: [(Story) => <GameStoryScope gameId="fm-2023"><QueryClientProvider client={queryClient}><Story /></QueryClientProvider></GameStoryScope>],
} satisfies Meta<typeof AnalyseLapHeader>;

export default meta;
type Story = StoryObj<typeof meta>;

export const KnownTires: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("img", { name: "Hard" })).toBeVisible();
  },
};

export const UnknownTires: Story = { args: { selectedLap: { ...lap, tyreCompound: null } as LapMeta } };
