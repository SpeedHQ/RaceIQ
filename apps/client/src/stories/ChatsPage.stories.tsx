import type { ChatLapSummary, ChatRow } from "@raceiq/shared/integrations/ai/chat-list";
import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect, fn } from "storybook/test";
import { ChatLapCard, MoreOnTrack } from "../components/chats/ChatLapCard";
import { ChatList } from "../components/chats/ChatList";

const lap = (id: number, lapNumber: number, lapTime: number): ChatLapSummary => ({
  id, sessionId: 12, lapNumber, lapTime, isValid: true, carName: "McLaren 720S GT3 Evo", trackName: "Brands Hatch", carId: "35", trackId: "7", gameId: "acc",
  processing: { state: "ready", stage: null, error: null },
});
const comparison: ChatRow = {
  threadId: "compare-41-57", type: "compare", question: "Where do I lose time in sector 2?", lapIds: [41, 57], laps: [lap(41, 3, 88.127), lap(57, 4, 89.29)],
  trackName: "Brands Hatch", createdAt: "2026-09-21T14:00:00.000Z", updatedAt: "2026-09-21T14:10:00.000Z",
};
const experiment: ChatRow = {
  threadId: "tune-session-5", type: "tune", question: "The rear is loose on exit. What should I change?", lapIds: [], laps: [],
  tune: { id: 5, seq: 1, name: "Rear wing test", carName: "BMW M4 GT3", trackId: "7", gameId: "acc" },
  trackName: "Brands Hatch", createdAt: "2026-09-20T14:00:00.000Z", updatedAt: "2026-09-20T14:10:00.000Z",
};
const deletedLap: ChatRow = { ...comparison, threadId: "lap-12", type: "analyse", question: null, lapIds: [12], laps: [], trackName: "", updatedAt: "2026-09-14T14:10:00.000Z" };

const meta = {
  component: ChatList,
  decorators: [(Story) => <div className="bg-app-bg p-4 [container:workspace_/_size]" style={{ width: 800, height: 720 }}><div className="h-full w-[300px]"><Story /></div></div>],
  args: {
    rows: [comparison, experiment, deletedLap],
    selectedId: comparison.threadId,
    search: "",
    filter: "all",
    now: new Date("2026-09-21T16:00:00.000Z"),
    onSearch: fn(),
    onFilter: fn(),
    onSelect: fn(),
    onDelete: fn(),
  },
} satisfies Meta<typeof ChatList>;

export default meta;
type Story = StoryObj<typeof meta>;

export const List: Story = {
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByText(experiment.question!));
    await expect(args.onSelect).toHaveBeenCalledWith(experiment.threadId);
    await expect(args.onDelete).not.toHaveBeenCalled();
  },
};

export const NoMatch: Story = {
  args: { rows: [], search: "Monza" },
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Show all chats" }));
    await expect(args.onSearch).toHaveBeenCalledWith("");
    await expect(args.onFilter).toHaveBeenCalledWith("all");
  },
};

export const ComparisonCard: Story = {
  render: () => <ChatLapCard gameId="acc" row={comparison} onOpen={fn()} onRefresh={fn()} />,
};

export const OneLapDeletedCard: Story = {
  render: () => <ChatLapCard gameId="acc" row={{ ...comparison, laps: [comparison.laps[1]] }} onOpen={fn()} onRefresh={fn()} />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Open comparison" })).toBeDisabled();
  },
};

export const ExperimentCard: Story = {
  render: () => <ChatLapCard gameId="acc" row={experiment} onOpen={fn()} onRefresh={fn()} />,
};

export const OtherChatsOnTrack: Story = {
  render: () => <MoreOnTrack rows={[experiment, comparison]} onSelect={fn()} />,
  decorators: [(Story) => <div className="bg-app-bg p-4 [container:workspace_/_size]" style={{ width: 1200, height: 400 }}><div className="w-[300px]"><Story /></div></div>],
};
