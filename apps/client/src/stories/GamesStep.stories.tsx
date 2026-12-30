import { useState, type ComponentProps } from "react";
import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { expect } from "storybook/test";
import { GamesStep } from "@raceiq/settings/ui";
import type { GameId } from "@raceiq/shared/games/ids";

type GameChoice = ComponentProps<typeof GamesStep>["choice"];

const NAMES: [GameId, string][] = [["fm-2023", "Forza Motorsport 2023"], ["f1-2025", "F1 2025"], ["acc", "Assetto Corsa Competizione"], ["iracing", "iRacing"], ["lmu", "Le Mans Ultimate"]];

function GamesStepStory({ installed, picked, ...state }: { installed: GameId[]; picked: GameId[] } & Pick<GameChoice, "saving" | "saveFailed">) {
  const [chosen, setChosen] = useState(picked);
  return (
    <main className="max-w-2xl bg-app-surface p-6 text-app-text">
      <GamesStep choice={{
        ...state,
        games: NAMES.map(([id, name]) => ({ id, name, detected: installed.includes(id), chosen: chosen.includes(id) })),
        setChosen: (id, on) => setChosen((current) => on ? [...current, id] : current.filter((other) => other !== id)),
      }} />
    </main>
  );
}

const meta = { component: GamesStepStory, args: { installed: [], picked: [], saving: false, saveFailed: false } } satisfies Meta<typeof GamesStepStory>;
export default meta;
type Story = StoryObj<typeof meta>;

export const InstalledGames: Story = { args: { installed: ["iracing", "lmu"], picked: ["iracing", "lmu"] } };

export const NoInstalledGames: Story = {
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText("Choose at least one game.")).toBeVisible();
    await userEvent.click(canvas.getByRole("switch", { name: "F1 2025" }));
    await expect(canvas.getByRole("switch", { name: "F1 2025" })).toBeChecked();
    await expect(canvas.queryByText("Choose at least one game.")).toBeNull();
  },
};

export const Saving: Story = {
  args: { picked: ["lmu"], saving: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("switch", { name: "Le Mans Ultimate" })).toHaveAttribute("aria-disabled", "true");
  },
};

export const SaveError: Story = {
  args: { picked: ["lmu"], saveFailed: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Save failed");
  },
};
