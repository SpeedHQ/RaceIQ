import { screen, within } from "@raceiq/test-dom";
import { type RouterHistory, useRouterState } from "@tanstack/react-router";
import { LmuSetupEditPage } from "../../ui/lmu/LmuSetupEditPage";
import type { SetupStageProps } from "../../ui/setup-tune/setup-parts";
import { openPage } from "./setups-page";

const Stage = ({ parts }: SetupStageProps) => <output aria-label="Lit parts">{parts.join(" ")}</output>;

export function EditPage() {
  const { path } = useRouterState({ select: ({ location }) => location.search }) as { path?: string };
  return <LmuSetupEditPage path={path} stage={Stage} />;
}

export const spin = (name: string) => screen.getByRole<HTMLInputElement>("spinbutton", { name });
export const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

export async function openEditor(path = "base.svm", history?: RouterHistory) {
  const page = await openPage(EditPage, `/lmu/setups/edit?path=${encodeURIComponent(path)}`, history);
  await screen.findByRole("spinbutton", { name: "Fuel Ratio" });
  const { user } = page;
  const raiseFuel = () => user.click(button("Raise Fuel Ratio"));
  const openSave = async () => {
    await user.click(button("Save"));
    const dialog = within(await screen.findByRole("dialog", { name: "Save or download edited setup" }));
    const save = dialog.getByRole<HTMLButtonElement>("button", { name: "Save new game-folder file" });
    const download = dialog.getByRole<HTMLButtonElement>("button", { name: "Download new SVM" });
    const rename = async (name: string) => {
      await user.clear(dialog.getByLabelText("New setup filename"));
      await user.type(dialog.getByLabelText("New setup filename"), name);
    };
    return { dialog, save, download, rename, acknowledge: () => user.click(dialog.getByRole("checkbox")) };
  };
  return { ...page, raiseFuel, openSave };
}
