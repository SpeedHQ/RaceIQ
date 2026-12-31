import { controlLabels, renderWithQueries, screen, testQueryClient, waitFor, within } from "@raceiq/test-dom";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { GameOverlayPage } from "../../ui/components/GameOverlayPage";

function editorSection(): HTMLElement {
  return screen.getByRole("heading", { name: "Overlay layout" }).closest("section")!;
}

/** The Game overlay page with its layout loaded, driven by the labels a driver sees. */
export async function openGameOverlay(queryClient = testQueryClient()) {
  const { user } = renderWithQueries(<ControlLabelsProvider labels={controlLabels}><GameOverlayPage /></ControlLabelsProvider>, queryClient);
  await waitFor(editorSection);
  const controls = within(screen.getByRole("region", { name: "Layouts" }));
  const select = (name: string) => controls.getByRole<HTMLSelectElement>("combobox", { name });
  const button = (name: string | RegExp) => screen.getByRole("button", { name });
  const unit = () => within(editorSection()).getByLabelText<HTMLSelectElement>(/^Layout units/);
  return {
    user,
    queryClient,
    button,
    unit,
    editor: () => within(editorSection()),
    game: () => select("Game").value,
    shown: () => select("Layout").selectedOptions[0]?.text,
    layouts: () => [...select("Layout").options].map((option) => option.text),
    rows: () => within(editorSection()).queryAllByRole("listitem").map((row) => row.textContent),
    unsaved: () => screen.queryByText("Unsaved changes") !== null,
    alert: () => screen.queryByRole("alert")?.textContent,
    hasButton: (name: string | RegExp) => screen.queryByRole("button", { name }) !== null,
    dialog: () => within(screen.getByRole("dialog")),
    pickGame: (gameId: string) => user.selectOptions(select("Game"), gameId),
    pickLayout: (name: string) => user.selectOptions(select("Layout"), name),
    pickUnit: (name: string) => user.selectOptions(unit(), name),
    press: (name: string | RegExp) => user.click(button(name)),
    /** What the page does when the server announces a layout change. */
    refresh: () => queryClient.invalidateQueries({ queryKey: ["overlays"] }),
  };
}
