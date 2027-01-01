import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect } from "storybook/test";
import { ActionLink, ActionRow, BigFigure, DetailCard } from "../components/logbook/parts";

const meta = {
  component: DetailCard,
  args: {
    title: "Circuit de Spa-Francorchamps",
    facts: <p className="text-app-text-muted">Full circuit, 7.0 km, 19 corners</p>,
    actions: <ActionRow><ActionLink main to="/review">Review best lap</ActionLink><ActionLink to="/track">Open track</ActionLink></ActionRow>,
    lead: <><BigFigure>2:31.480</BigFigure><p>1.000 s faster than before</p></>,
    picture: (
      <svg viewBox="0 0 200 120" role="img" aria-label="Track map" className="h-full w-full">
        <path d="M20 90 L60 20 L120 35 L180 25 L150 100 Z" fill="none" stroke="var(--app-text)" strokeWidth={4} strokeLinejoin="round" />
      </svg>
    ),
    children: <p className="text-app-text-muted">Every lap in order</p>,
  },
  decorators: [(Story) => <div className="h-[760px] bg-app-bg p-4 text-app-text [container:workspace/size]"><Story /></div>],
} satisfies Meta<typeof DetailCard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Track: Story = {
  play: async ({ canvas }) => {
    const title = canvas.getByRole("heading").getBoundingClientRect();
    const actions = canvas.getByRole("link", { name: "Open track" }).getBoundingClientRect();
    await expect(actions.left).toBeGreaterThan(title.left);
    await expect(actions.top).toBeLessThan(title.bottom);
  },
};

export const Narrow: Story = {
  decorators: [(Story) => <div className="max-w-[360px]"><Story /></div>],
};
