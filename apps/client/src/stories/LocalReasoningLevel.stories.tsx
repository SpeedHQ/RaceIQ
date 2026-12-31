import { LocalReasoningLevel } from "@raceiq/settings/ui";
import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect, fn } from "storybook/test";

const meta = {
  component: LocalReasoningLevel,
  args: {
    id: "local-reasoning",
    reasoning: { allowedOptions: ["on", "off"], default: "on", selectable: ["on", "off"] },
    value: null,
    onChange: fn(),
  },
} satisfies Meta<typeof LocalReasoningLevel>;

export default meta;
type Story = StoryObj<typeof meta>;

export const KnownDefault: Story = {};

export const ModelDefaultOnly: Story = { args: { reasoning: null } };

export const OnOnly: Story = {
  args: { reasoning: { allowedOptions: ["on"], default: null, selectable: ["on"] }, value: "on" },
};

export const OptionsUnavailable: Story = {
  args: { reasoning: { allowedOptions: ["on", "off"], default: "on", selectable: [] } },
};

export const LoadingModels: Story = { args: { reasoning: null, loading: true } };

export const Checking: Story = { args: { checking: true } };

export const Rejected: Story = {
  args: { problem: "The server rejected Off, so the setting was not changed. This model always thinks." },
};

export const Ignored: Story = {
  args: { problem: "The server accepted Off but did not apply it, so the setting was not changed." },
};

export const ChooseWithKeyboard: Story = {
  play: async ({ args, canvas, userEvent }) => {
    const field = canvas.getByRole("combobox", { name: "Reasoning level" });
    await userEvent.click(field);
    await userEvent.type(field, "Off");
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect(args.onChange).toHaveBeenCalledWith("off");
  },
};
