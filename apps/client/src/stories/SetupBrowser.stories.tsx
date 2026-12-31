import type { ComponentProps } from "react";
import type { Meta, StoryObj } from "@storybook/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { userEvent, within } from "storybook/test";
import { SetupBrowser, type SetupSettingGroup, type SourceTab, type TuneRow } from "@raceiq/setups/ui";

const noLaps = { lapCount: 0, tracks: [] };

function setupValues(pressure: number, wing: number, compound = "Soft"): SetupSettingGroup[] {
  return [
    { title: "Tires", rows: [{ label: "Compound", value: compound }, { label: "Front pressure", value: pressure.toFixed(2), unit: "bar" }, { label: "Rear pressure", value: "1.80", unit: "bar" }] },
    { title: "Alignment", rows: [{ label: "Front camber", value: "-1.5\u00b0" }, { label: "Rear camber", value: "-1.0\u00b0" }] },
    { title: "Aero", rows: [{ label: "Front downforce", value: "120", unit: "kgf" }, { label: "Rear downforce", value: String(wing), unit: "kgf" }] },
    { title: "Brakes", rows: [{ label: "Balance", value: "52%" }, { label: "Pressure", value: "100%" }] },
  ];
}

const twoTrackLaps = {
  lapCount: 11,
  tracks: [
    { trackId: "7", lapCount: 7, bestLapTime: 138.914, sectorTimes: [41.116, 58.871, 38.927] },
    { trackId: "12", lapCount: 4, bestLapTime: 415.2, sectorTimes: null },
  ],
};

const rows: TuneRow[] = [
  {
    key: "community-1",
    id: "community-1",
    dbId: null,
    name: "Spa Qualifying",
    author: "SpeedHQ",
    source: "community",
    category: "circuit",
    carId: "2860",
    trackId: "7",
    lapTimeSec: 137.421,
    lapTimeRaw: "2:17.421",
    lapTimeTrack: "Spa-Francorchamps",
    description: "Low-drag qualifying setup for Spa.",
    lapStats: noLaps,
    settings: setupValues(1.90, 240),
  },
  {
    key: "community-2",
    id: "community-2",
    dbId: null,
    name: "Nordschleife Endurance",
    author: "Community",
    source: "community",
    category: "circuit",
    carId: "2860",
    trackId: "12",
    lapTimeSec: 412.887,
    lapTimeRaw: "6:52.887",
    lapTimeTrack: "Nürburgring",
    description: "Stable long-run setup.",
    lapStats: noLaps,
    settings: setupValues(1.80, 310),
  },
  {
    key: "user-1",
    id: "user-1",
    dbId: 1,
    name: "My Spa Race Tune",
    author: "You",
    source: "user",
    category: "circuit",
    carId: "1742",
    trackId: "7",
    lapTimeSec: null,
    lapTimeRaw: null,
    lapTimeTrack: null,
    description: "Personal race setup, work in progress.",
    lapStats: twoTrackLaps,
    settings: setupValues(1.85, 260),
  },
  {
    key: "user-2",
    id: "user-2",
    dbId: 2,
    name: "Wet Weather Safe",
    author: "You",
    source: "user",
    category: "wet",
    carId: "1742",
    trackId: null,
    lapTimeSec: null,
    lapTimeRaw: null,
    lapTimeTrack: null,
    description: "Soft springs, high downforce.",
    lapStats: noLaps,
    settings: setupValues(1.70, 330, "Wet"),
  },
];

const moreRows: TuneRow[] = [
  ...rows,
  { ...rows[2]!, key: "user-3", id: "user-3", dbId: 3, name: "Spa Sprint", lapStats: noLaps, settings: setupValues(1.95, 250) },
  { ...rows[2]!, key: "user-4", id: "user-4", dbId: 4, name: "Nordschleife Night", trackId: "12", lapStats: noLaps, settings: setupValues(1.85, 300) },
];

const carNames: Record<string, string> = {
  "2860": "Aston Martin Vantage GT3",
  "1742": "Chevrolet Corvette C8.R",
};

const trackNames: Record<string, string> = {
  "7": "Spa-Francorchamps",
  "12": "Nürburgring",
};

const trackOptions = [
  { value: "any", label: "Any track" },
  { value: "7", label: "Spa-Francorchamps" },
  { value: "12", label: "Nürburgring" },
];

const carOptions = [
  { value: "any", label: "Any car" },
  { value: "2860", label: "Aston Martin Vantage GT3" },
  { value: "1742", label: "Chevrolet Corvette C8.R" },
];

const sources: SourceTab[] = [
  { key: "all", label: "All" },
  { key: "community", label: "Community" },
  { key: "user", label: "Yours" },
];

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });

const meta: Meta<typeof SetupBrowser> = {
  title: "Setups/SetupBrowser",
  component: SetupBrowser,
  parameters: {
    layout: "fullscreen",
  },
  decorators: [
    (Story) => (
      <QueryClientProvider client={queryClient}>
        <div className="[container:workspace_/_size]" style={{ height: "100vh", overflow: "auto", background: "var(--app-bg)" }}>
          <Story />
        </div>
      </QueryClientProvider>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof SetupBrowser>;

const catalogue: ComponentProps<typeof SetupBrowser> = {
  gameId: "fm-2023",
  rows,
  carNames,
  trackNames,
  trackOptions,
  carOptions,
  sources,
  settings: (row) => row.settings as SetupSettingGroup[],
};

const allData = {
  ...catalogue,
  onClone: () => {},
  onEdit: () => {},
  onDelete: async () => {},
  onDuplicate: () => {},
  onNewTune: () => {},
};

async function compareCorvetteSetups(canvasElement: HTMLElement, others: readonly string[]) {
  const canvas = within(canvasElement);
  await userEvent.click(canvas.getByRole("button", { name: /Corvette/ }));
  await userEvent.click(canvas.getByRole("button", { name: "Compare" }));
  const setups = within(canvas.getByRole("region", { name: "Setups" }));
  for (const name of others) await userEvent.click(setups.getByText(name));
}

export const AllData: Story = { args: allData };

export const AllDataReadOnly: Story = { args: catalogue };

export const LapsOnTwoTracks: Story = {
  args: allData,
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: /Corvette/ }));
  },
};

export const CompareTwo: Story = {
  args: { ...allData, rows: moreRows },
  play: ({ canvasElement }) => compareCorvetteSetups(canvasElement, ["Wet Weather Safe"]),
};

export const CompareFour: Story = {
  args: { ...allData, rows: moreRows },
  play: ({ canvasElement }) => compareCorvetteSetups(canvasElement, ["Wet Weather Safe", "Spa Sprint", "Nordschleife Night"]),
};

export const Empty: Story = { args: { ...allData, rows: [] } };
