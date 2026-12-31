import { AssistantRuntimeProvider, type ThreadMessageLike, useExternalStoreRuntime } from "@assistant-ui/react";
import { Thread, VoiceContext, type VoiceControls } from "@raceiq/assistant-ui/ui";
import { TooltipProvider } from "@raceiq/client-ui/tooltip";
import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect } from "storybook/test";

type Parts = Exclude<ThreadMessageLike["content"], string>;

const call = (toolName: string, outcome: { result?: string; isError?: boolean } = {}) => ({ type: "tool-call" as const, toolCallId: toolName, toolName, args: { lapA: 7, lapB: 8 }, argsText: '{"lapA":7,"lapB":8}', ...outcome });
const answer = { type: "text" as const, text: "You lose most of the time in **Paddock Hill**.\n\n| Corner | Loss |\n| --- | --- |\n| Paddock Hill | 0.31 s |\n| Druids | 0.12 s |\n\nBrake 8 m later and release the pedal sooner." };
const turn = (content: Parts, status: ThreadMessageLike["status"]): ThreadMessageLike[] => [
  { id: "question", role: "user", content: "Where do I lose time against lap 8?" },
  { id: "answer", role: "assistant", content, status },
];

function voiceControls(snapshot: Partial<VoiceControls["snapshot"]>, setup: Partial<VoiceControls["setup"]["model"]> | null = null): VoiceControls {
  const active = setup === null;
  return {
    snapshot: { phase: active ? "listening" : "off", mode: "auto", partial: "", error: null, utterance: null, muted: false, talking: false, notice: null, replayId: null, preparing: false, ...snapshot },
    session: { active, subscribeInput: () => () => {}, setMuted: () => {}, setTalking: () => {} } as unknown as VoiceControls["session"],
    disabled: false,
    setup: { open: !active, model: { failed: false, installing: false, install: () => {}, check: async () => { throw new Error("Not used"); }, ...setup } },
    toggle: () => {}, begin: () => {}, setMode: () => {}, close: () => {},
  };
}

function Chat({ messages, voice = null }: { messages: ThreadMessageLike[]; voice?: VoiceControls | null }) {
  const runtime = useExternalStoreRuntime({ messages, isRunning: messages.at(-1)?.status?.type === "running", convertMessage: (message: ThreadMessageLike) => message, onNew: async () => {} });
  return <AssistantRuntimeProvider runtime={runtime}><TooltipProvider><VoiceContext value={voice}><Thread kind="compare" /></VoiceContext></TooltipProvider></AssistantRuntimeProvider>;
}

const meta = {
  component: Chat,
  decorators: [(Story) => <div className="h-[42rem] w-[380px] overflow-hidden rounded-app-card bg-app-card text-app-text"><Story /></div>],
} satisfies Meta<typeof Chat>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = { args: { messages: [] } };

export const CallRunning: Story = {
  args: { messages: turn([call("get_compare_analysis", { result: "2 corners" }), call("get_corner_metrics")], { type: "running" }) },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("button", { name: "2 calls" })).toHaveAttribute("aria-expanded", "true");
    await expect(canvas.getByRole("button", { name: /^get_corner_metrics Running/ })).toBeVisible();
  },
};

export const Answered: Story = {
  args: { messages: turn([call("get_compare_analysis", { result: "2 corners" }), call("get_corner_metrics", { result: "0.31 s" }), answer], { type: "complete", reason: "stop" }) },
  play: async ({ canvas, userEvent }) => {
    const calls = await canvas.findByRole("button", { name: "2 calls" });
    await expect(calls).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(calls);
    await expect(await canvas.findByRole("button", { name: /^get_corner_metrics Used tool/ })).toBeVisible();
  },
};

export const CallFailed: Story = {
  args: { messages: turn([call("get_corner_metrics", { result: "Lap 8 has no telemetry", isError: true }), answer], { type: "complete", reason: "stop" }) },
};

export const CallNeedsApproval: Story = {
  args: { messages: turn([call("get_corner_metrics")], { type: "requires-action", reason: "tool-calls" }) },
};

const answered = turn([answer], { type: "complete", reason: "stop" });

export const VoiceListening: Story = {
  args: { messages: answered, voice: voiceControls({ partial: "How does the braking differ at" }) },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("status")).toHaveTextContent("Listening");
    await expect(canvas.getByText("How does the braking differ at")).toBeVisible();
    await expect(canvas.queryByRole("textbox")).toBeNull();
  },
};

export const VoiceThinking: Story = { args: { messages: answered, voice: voiceControls({ phase: "thinking" }) } };

export const VoiceMuted: Story = { args: { messages: answered, voice: voiceControls({ muted: true }) } };

export const VoicePushToTalk: Story = { args: { messages: answered, voice: voiceControls({ mode: "push-to-talk" }) } };

export const VoiceSetup: Story = {
  args: { messages: answered, voice: voiceControls({}, { status: { language: "en", model: "parakeet-110m", state: "missing", downloadBytes: 702_545_920 } }) },
};

export const VoiceInstalling: Story = {
  args: { messages: answered, voice: voiceControls({}, { status: { language: "en", model: "parakeet-110m", state: "installing", downloadBytes: 0, progress: { stage: "unpacking", percent: 72 } } }) },
};
