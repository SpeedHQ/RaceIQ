import { controlLabels, renderWithQueries, screen, waitFor } from "@raceiq/test-dom";
import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { ControlLabelsProvider } from "../../src/control-labels";
import { Dialog, DialogContent, DialogTitle, DialogTrigger, PopupBounds } from "../../src/dialog";
import { DropdownMenu } from "../../src/DropdownMenu";
import { Tooltip as InfoTooltip } from "../../src/InfoTooltip";
import { SearchMultiSelect } from "../../src/SearchMultiSelect";
import { SearchSelect } from "../../src/SearchSelect";

const RECT = { left: 0, top: 1080, width: 1920, height: 1080 };
const OPTIONS = [{ value: "a", label: "Option A" }];

const POPUPS: { name: string; ui: ReactNode; open: () => HTMLElement }[] = [
  { name: "dialog", ui: <Dialog><DialogTrigger>Open</DialogTrigger><DialogContent><DialogTitle>Popup text</DialogTitle></DialogContent></Dialog>, open: () => screen.getByText("Open") },
  { name: "dropdown menu", ui: <DropdownMenu trigger="Open" items={[{ key: "a", label: "Popup text", onClick: () => undefined }]} />, open: () => screen.getByText("Open") },
  { name: "tooltip", ui: <InfoTooltip content="Popup text">Open</InfoTooltip>, open: () => screen.getByText("Open") },
  { name: "multi select", ui: <SearchMultiSelect buttonLabel="Open" options={[{ key: "a", label: "Popup text" }]} isSelected={() => false} onSelect={() => undefined} />, open: () => screen.getByText("Open") },
  { name: "search select", ui: <SearchSelect value="" onChange={() => undefined} options={[{ value: "a", label: "Popup text" }]} />, open: () => screen.getByRole("combobox") },
];

function show(ui: ReactNode) {
  return renderWithQueries(<ControlLabelsProvider labels={controlLabels}>{ui}</ControlLabelsProvider>);
}
const bounds = () => document.querySelector("[data-slot='popup-bounds']");

describe("popup bounds", () => {
  for (const { name, ui, open } of POPUPS) {
    test(`a ${name} opens inside the bounds, and in the document without them`, async () => {
      const bounded = show(<PopupBounds rect={RECT}>{ui}</PopupBounds>);
      await bounded.user.click(open());
      expect(bounds()!.contains(await waitFor(() => screen.getByText("Popup text")))).toBe(true);
      bounded.unmount();

      const free = show(ui);
      await free.user.click(open());
      const popup = await waitFor(() => screen.getByText("Popup text"));
      expect(bounds()).toBeNull();
      expect(free.container.contains(popup)).toBe(false);
    });
  }

  test("a select inside a bounded dialog stays within the dialog's portal and the bounds", async () => {
    const { user } = show(
      <PopupBounds rect={RECT}>
        <Dialog><DialogTrigger>Open</DialogTrigger><DialogContent><DialogTitle>Title</DialogTitle><SearchSelect value="" onChange={() => undefined} options={OPTIONS} /></DialogContent></Dialog>
      </PopupBounds>,
    );
    await user.click(screen.getByText("Open"));
    await user.click(await waitFor(() => screen.getByRole("combobox")));
    const option = await waitFor(() => screen.getByText("Option A"));
    expect(option.closest("[data-slot='dialog-portal']")).not.toBeNull();
    expect(bounds()!.contains(option)).toBe(true);
  });

  test("only a bounded dialog takes its height limit from the bounds", async () => {
    const dialog = <Dialog defaultOpen><DialogContent size="lg" className="max-h-[90vh]"><DialogTitle>Title</DialogTitle></DialogContent></Dialog>;
    const popup = () => waitFor(() => screen.getByRole("dialog"));
    const bounded = show(<PopupBounds rect={RECT}>{dialog}</PopupBounds>);
    expect((await popup()).className).toContain("max-h-[90%]");
    bounded.unmount();
    show(dialog);
    expect((await popup()).className).toContain("max-h-[90vh]");
  });
});
