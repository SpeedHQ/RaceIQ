import { AssistantRuntimeProvider, ThreadPrimitive, type ThreadMessageLike, useLocalRuntime } from "@assistant-ui/react";
import { ThreadMessage, ToolWidget } from "@raceiq/assistant-ui/ui";
import { TooltipProvider } from "@raceiq/client-ui/tooltip";
import type { ToolWidgetData, ToolWidgetResult } from "@raceiq/shared/integrations/ai/tool-widgets";
import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect } from "storybook/test";

const meta: Meta<typeof ToolWidget> = {
  title: "AI/Tool widgets",
  component: ToolWidget,
  parameters: { layout: "centered" },
  decorators: [(Story, { parameters }) => <div className={parameters.wide ? "w-3xl bg-app-bg p-2" : "w-88 bg-app-bg p-2"}><Story /></div>],
};
export default meta;
type Story = StoryObj<typeof ToolWidget>;

function show(widget: ToolWidgetResult): Story {
  return { args: { widget } };
}

const corner = (label: string, timeA: number, timeB: number) => ({ label, timeA, timeB, deltaSeconds: Math.round((timeA - timeB) * 1000) / 1000 });
const spaCorners = [
  corner("La Source", 11.42, 11.27), corner("Eau Rouge", 6.81, 6.79), corner("Les Combes", 9.63, 10.03), corner("Rivage", 8.94, 8.94), corner("Pouhon", 7.12, 7.31), corner("Stavelot", 0, 0),
];
const comparison = (corners: typeof spaCorners): ToolWidgetData<"compare_laps"> => ({
  ok: true, lapA: { lapId: 41, lapNumber: 4, lapTime: 137.912 }, lapB: { lapId: 44, lapNumber: 7, lapTime: 138.334 }, timeDeltaSec: -0.422, corners,
});

export const LapComparison: Story = show({ tool: "compare_laps", data: comparison(spaCorners) });

export const LongLapComparison: Story = show({ tool: "compare_laps", data: comparison(Array.from({ length: 27 }, (_, index) => corner(`Turn ${index + 1}`, 5 + Math.sin(index) * 0.2, 5))) });

export const SavedAnalysis: Story = show({ tool: "get_compare_analysis", data: {
  available: true, lapAId: 41, lapBId: 44,
  analysis: { segments: [{ name: "La Source", deltaSeconds: 0.15 }, { name: "Kemmel straight" }, { name: "Les Combes", deltaSeconds: -0.4 }] },
} });

export const PracticeComparison: Story = show({ tool: "get_segment_gaps", data: {
  available: true, targetLap: 12, referenceLap: 9, practiceComparison: true,
  segments: [{ name: "T1", targetMinusReferenceSeconds: 0.084 }, { name: "T2", targetMinusReferenceSeconds: null }, { name: "T3", targetMinusReferenceSeconds: 0.231 }],
} });

const frontWing = { component: "Front Wing", from: 20, to: 22, min: 0, max: 50 };

export const ProposedSetupChange: Story = show({ tool: "preview_change", data: { ok: true, noop: false, scale: "native", ...frontWing } });

export const ProposedClickWithoutRange: Story = show({ tool: "preview_change", data: {
  ok: true, noop: false, scale: "clicks", component: "Rear wing (REARWING.RWSetting)", from: 6, to: 7, min: null, max: null,
} });

export const AppliedSetupFile: Story = show({ tool: "apply_changes", data: {
  ok: true, version: 3, label: "v1.2", fileName: "monza-race_v1.2.json", fileWritten: true, scale: "native", skipped: [],
  applied: [{ component: "Front Anti-Roll Bar", from: 5, to: 6, min: 0, max: 40 }, { component: "Brake Bias", from: 55.4, to: 54.8, min: 47, max: 68 }],
} });

export const AppliedWithoutFile: Story = show({ tool: "apply_changes", data: {
  ok: true, version: 2, label: "v1.1", fileName: "v1.1", fileWritten: false, scale: "native",
  applied: [frontWing], skipped: [{ component: "Rear Wing", reason: "already at the limit" }],
} });

const brakePoint = (directionToTryOnTarget: "earlier" | "later", testBrakeOnDistanceM: number) => ({
  measurement: "first-brake-application" as const, directionToTryOnTarget, phase: "entry" as const,
  targetLap: 4, referenceLap: 7, metres: 8, targetLapDistanceM: 2412, testBrakeOnDistanceM,
});
const times = { targetSeconds: 9.83, referenceSeconds: 9.63, referenceLap: 7, quickerBySeconds: 0.2 };

export const BrakeEarlier: Story = show({ tool: "select_corner_action", data: [{ name: "Les Combes", ...times, instruction: brakePoint("earlier", 2404) }] });

export const BrakeLater: Story = show({ tool: "select_corner_action", data: [{ name: "Les Combes", ...times, instruction: brakePoint("later", 2420) }] });

export const LineAndUnchangedCorners: Story = show({ tool: "select_corner_action", data: [
  { name: "Pouhon", ...times, instruction: { measurement: "driven-line-offset", directionToTryOnTarget: "wider", phase: "exit", targetLap: 4, referenceLap: 7, metres: 2, targetLapDistanceM: 3890 } },
  { name: "Stavelot", targetSeconds: 6.1, referenceSeconds: null, referenceLap: null, quickerBySeconds: null, instruction: null },
] });

const drill = {
  ok: true as const, version: 2, label: "v1.1", title: "Brake 10 m later into Les Combes",
  instruction: "Hold the brake to the 40 m board instead of the 50 m, then release progressively to the apex.",
};

export const CornerDrill: Story = show({ tool: "record_drill", data: { ...drill, corners: ["Les Combes", "Malmedy"] } });

export const WholeLapDrill: Story = show({ tool: "record_drill", data: { ...drill, title: "Shift at 11,500 rpm", instruction: "Shift up one light earlier all lap.", corners: [] } });

const currentSetup = { frontWing: 20, rearWing: 14, diffOnThrottle: 55, frontCamber: -3, frontBrakeBias: 58, brakePressure: 95, frontLeftTyrePressure: 23.5 };
function communitySetup(rank: number, lapTime: string, author: string, changed: Record<string, number>): ToolWidgetData<"compare_f1_setup_to_catalog">["references"][number] {
  const delta = Object.fromEntries(Object.entries(changed).map(([field, value]) => [field, Math.round((value - currentSetup[field as keyof typeof currentSetup]) * 100) / 100]));
  return { rank, lapTime, author, team: "Any", weather: "Dry", inputDevice: "Wheel", setup: { ...currentSetup, ...changed }, delta };
}
const topSetup = communitySetup(1, "1:18.402", "ApexHunter", { frontWing: 24, rearWing: 10, frontBrakeBias: 55, frontLeftTyrePressure: 24.1 });
const secondSetup = communitySetup(2, "1:18.655", "SlipstreamSam", { frontWing: 31, diffOnThrottle: 40, frontCamber: -2.7 });

export const CommunitySetups: Story = {
  ...show({ tool: "compare_f1_setup_to_catalog", data: { available: true, lapId: 41, trackName: "Monza", currentSetup, references: [topSetup, secondSetup] } }),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("row", { name: /Front Wing\s*20\s*24/ })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "#2" }));
    await expect(canvas.getByRole("row", { name: /Front Wing\s*20\s*31/ })).toBeVisible();
    await expect(canvas.queryByRole("row", { name: /Brake Bias/ })).toBeNull();
  },
};

export const OneCommunitySetup: Story = show({ tool: "compare_f1_setup_to_catalog", data: { available: true, lapId: 41, trackName: "Monza", currentSetup, references: [topSetup] } });

const messages: ThreadMessageLike[] = [
  { role: "user", content: "Why was lap 4 quicker than lap 7, and what should I change?" },
  {
    role: "assistant",
    content: [
      { type: "tool-call", toolCallId: "symptoms", toolName: "get_symptoms", argsText: "{}", result: { ok: true } },
      { type: "tool-call", toolCallId: "compare", toolName: "compare_laps", argsText: "{}", result: comparison(spaCorners) },
      { type: "text", text: "Les Combes made the difference: you carried the brake deeper there. A little more front wing would help the nose at the entry." },
      { type: "tool-call", toolCallId: "preview", toolName: "preview_change", argsText: "{}", result: { ok: true, noop: false, scale: "native", ...frontWing } },
      { type: "text", text: "Shall I save it?" },
    ],
  },
];

function Conversation() {
  const runtime = useLocalRuntime({ run: async () => ({ content: [] }) }, { initialMessages: messages });
  return (
    <TooltipProvider>
      <AssistantRuntimeProvider runtime={runtime}>
        <ThreadPrimitive.Root className="@container space-y-6"><ThreadPrimitive.Messages>{() => <ThreadMessage />}</ThreadPrimitive.Messages></ThreadPrimitive.Root>
      </AssistantRuntimeProvider>
    </TooltipProvider>
  );
}

export const ReplyInSidebar: Story = { render: () => <Conversation /> };

export const ReplyInWideChat: Story = {
  render: () => <Conversation />,
  parameters: { wide: true },
};
