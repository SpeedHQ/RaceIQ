import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect, fn } from "storybook/test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { availableSpectateFocusModes, buildSpectateFocus, SpectateFocusToolbar } from "@raceiq/lap-replay/ui";
import { lapA, lapB, session } from "./fixtures/spectate-laps";
import { LapReplayHostProvider } from "../features/lap-replay-host";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
queryClient.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);

type SpectateFocusMode = Parameters<typeof buildSpectateFocus>[1];

interface ToolbarStoryProps {
  mode: SpectateFocusMode;
  comparing: boolean;
  inputWall: boolean;
  onChange: (mode: SpectateFocusMode) => void;
  onInputWallChange: (enabled: boolean) => void;
}

function ToolbarStory({ mode, comparing, inputWall, onChange, onInputWallChange }: ToolbarStoryProps) {
  const pair = session(comparing ? lapB : null, lapA);
  return (
    <div className="relative h-72 w-80 border border-app-border bg-app-bg">
      <SpectateFocusToolbar
        focus={buildSpectateFocus(pair, mode)}
        availableModes={availableSpectateFocusModes(pair)}
        single={!comparing}
        inputWall={inputWall}
        onChange={onChange}
        onInputWallChange={onInputWallChange}
      />
    </div>
  );
}

const meta = {
  component: ToolbarStory,
  args: { mode: "speed", comparing: true, inputWall: false, onChange: fn(), onInputWallChange: fn() },
  parameters: { layout: "padded" },
  decorators: [(Story) => <QueryClientProvider client={queryClient}><LapReplayHostProvider><Story /></LapReplayHostProvider></QueryClientProvider>],
} satisfies Meta<typeof ToolbarStory>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Compare: Story = {
  play: async ({ canvas, userEvent, args }) => {
    await expect(canvas.getByRole("button", { name: "Speed" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(canvas.getByRole("button", { name: "Balance" }));
    await expect(args.onChange).toHaveBeenCalledWith("balance");
  },
};

export const SingleLap: Story = { args: { comparing: false } };

export const InputsWithWall: Story = {
  args: { mode: "inputs", inputWall: true },
  play: async ({ canvas, userEvent, args }) => {
    const wall = canvas.getByRole("switch");
    await expect(wall).toBeChecked();
    await userEvent.click(wall);
    await expect(args.onInputWallChange).toHaveBeenCalledWith(false);
  },
};
