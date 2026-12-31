import { act, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { createBrowserHistory } from "@tanstack/react-router";
import { button, EditPage, openEditor, spin } from "../support/lmu-editor";
import { LmuSetupApi, lmuDocument, lmuFixture } from "../support/lmu-setup-api";
import { openPage } from "../support/setups-page";

afterEach(() => mock.restore());

const fuelIn = (bytes: Uint8Array) => lmuDocument(bytes).settings.get("GENERAL.FuelSetting")!.index;

describe("opening an LMU setup", () => {
  test("a missing file and a missing address show why, without an editor", async () => {
    LmuSetupApi.install("base.svm");
    const { user, router, at } = await openPage(EditPage, "/lmu/setups/edit?path=gone.svm");
    expect((await screen.findByRole("alert")).textContent).toBe("Setup not found");
    expect(screen.queryByRole("spinbutton")).toBeNull();
    await act(() => router.navigate({ to: "/lmu/setups/edit" as never, search: {} as never }));
    expect((await screen.findByRole("alert")).textContent).not.toBe("Setup not found");
    await user.click(button("Setups"));
    await waitFor(() => expect(at()).toBe("/lmu/setups"));
  });

  test("a slow answer for the setup you left does not replace the one you opened", async () => {
    const api = LmuSetupApi.install("base.svm", "other.svm");
    const slow = Promise.withResolvers<void>();
    api.slow.set("base.svm", slow.promise);
    const { router } = await openPage(EditPage, "/lmu/setups/edit?path=base.svm");
    expect(screen.getByRole("status")).toBeDefined();
    await act(() => router.navigate({ to: "/lmu/setups/edit" as never, search: { path: "other.svm" } as never }));
    await screen.findByRole("spinbutton", { name: "Fuel Ratio" });
    slow.resolve();
    await waitFor(() => expect(api.answered).toEqual(["other.svm", "base.svm"]));
    await act(() => Promise.resolve());
    expect(screen.getByRole("button", { name: /other\.svm/ })).toBeDefined();
    expect(screen.queryByRole("button", { name: /base\.svm/ })).toBeNull();
  });
});

describe("editing an LMU setup", () => {
  test("edits outlive a refreshed list of setups, and reset returns the values of the file", async () => {
    const api = LmuSetupApi.install("base.svm");
    const { user, queryClient, raiseFuel } = await openEditor();
    expect([spin("Fuel Ratio").value, button("Save").disabled]).toEqual(["95", true]);
    await raiseFuel();
    api.files.set("from-another-tab.svm", lmuFixture);
    await act(() => queryClient.invalidateQueries({ queryKey: ["lmu-setup-files"] }));
    await user.click(await screen.findByRole("button", { name: /base\.svm/ }));
    expect(await screen.findByRole("menuitem", { name: "from-another-tab.svm" })).toBeDefined();
    await user.keyboard("{Escape}");
    expect([spin("Fuel Ratio").value, button("Save").disabled]).toEqual(["96", false]);
    await user.click(button("Reset edits"));
    expect([spin("Fuel Ratio").value, button("Save").disabled]).toEqual(["95", true]);
  });

  test("a changed setting is listed and goes back to the value of the file", async () => {
    LmuSetupApi.install("base.svm");
    const { user, raiseFuel } = await openEditor();
    const changes = within(screen.getByRole("region", { name: "Changes" }));
    expect(changes.getByText("As in the setup file")).toBeDefined();
    await raiseFuel();
    expect(changes.queryByText("As in the setup file")).toBeNull();
    await user.click(changes.getByRole("button", { name: /Fuel Ratio/ }));
    expect([spin("Fuel Ratio").value, button("Save").disabled]).toEqual(["95", true]);
    expect(changes.getByText("As in the setup file")).toBeDefined();
  });

  test("a focused setting shows its value and part, also while the pointer rests on another", async () => {
    LmuSetupApi.install("base.svm");
    const { user } = await openEditor();
    await user.hover(spin("Tyre pressure, front left"));
    act(() => button("Raise Wing, rear").focus());
    expect(screen.getByLabelText("Lit parts").textContent).toBe("rearWing");
    const detail = within(screen.getByTestId("setup-detail"));
    expect(detail.getByRole("heading", { name: "Wing, rear" })).toBeDefined();
    expect(detail.getByText("8.5 deg")).toBeDefined();
  });

  test("the full name of the setup stays readable when the header cuts it off", async () => {
    const name = `${"endurance-".repeat(12)}race.svm`;
    LmuSetupApi.install(name);
    await openEditor(name);
    expect(within(screen.getByRole("heading", { level: 1 })).getByTitle(name)).toBeDefined();
  });

  test("leaving with edits asks first", async () => {
    LmuSetupApi.install("base.svm");
    const { user, raiseFuel, at } = await openEditor();
    await raiseFuel();
    const leave = async (answer: string) => {
      await user.click(button("Cancel"));
      await user.click(within(await screen.findByRole("dialog", { name: "Discard pending edits?" })).getByRole("button", { name: answer }));
    };
    await leave("Keep editing");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(at()).toBe("/lmu/setups/edit?path=base.svm");
    expect(spin("Fuel Ratio").value).toBe("96");
    await leave("Discard edits");
    await waitFor(() => expect(at()).toBe("/lmu/setups"));
  });

  test("reloading or closing the page asks first only while there are unsaved edits", async () => {
    LmuSetupApi.install("base.svm");
    const before = window.location.href;
    window.history.replaceState(null, "", "/lmu/setups/edit?path=base.svm");
    const history = createBrowserHistory();
    try {
      const { user, raiseFuel, openSave } = await openEditor("base.svm", history);
      const asksToStay = () => {
        const reload = new Event("beforeunload", { cancelable: true });
        window.dispatchEvent(reload);
        return reload.defaultPrevented;
      };
      expect(asksToStay()).toBe(false);
      await raiseFuel();
      expect(asksToStay()).toBe(true);
      const { save, rename, acknowledge } = await openSave();
      await rename("edited.svm");
      await acknowledge();
      await user.click(save);
      await screen.findByRole("button", { name: /edited\.svm/ });
      expect(asksToStay()).toBe(false);
    } finally {
      history.destroy();
      window.history.replaceState(null, "", before);
    }
  });

  test("a refused save keeps the edits, and a saved one opens the new file without touching the old", async () => {
    const api = LmuSetupApi.install("base.svm");
    const { user, raiseFuel, openSave, at } = await openEditor();
    await raiseFuel();
    const { dialog, save, rename, acknowledge } = await openSave();
    expect(save.disabled).toBe(true);
    await acknowledge();
    api.refuseSave = "Source setup changed";
    await user.click(save);
    expect((await dialog.findByRole("alert")).textContent).toBe("Source setup changed");
    expect(screen.getByLabelText<HTMLInputElement>("Fuel Ratio", { selector: "input" }).value).toBe("96");

    api.refuseSave = null;
    await rename("edited.svm");
    await user.click(save);
    await waitFor(() => expect(at()).toBe("/lmu/setups/edit?path=edited.svm"));
    await screen.findByRole("button", { name: /edited\.svm/ });
    expect(spin("Fuel Ratio").value).toBe("96");
    expect([fuelIn(api.files.get("edited.svm")!), api.files.get("base.svm")]).toEqual([96, lmuFixture]);
    expect(api.saves.at(-1)).toMatchObject({ source: { kind: "file", path: "base.svm" }, fileName: "edited.svm", edits: [{ id: "GENERAL.FuelSetting", delta: 1 }] });
  });

  test("without the game folder the edited setup can only be downloaded", async () => {
    const api = LmuSetupApi.install("base.svm");
    api.baseDir = null;
    const files: { name: string; blob: Blob }[] = [];
    let blob: Blob;
    spyOn(URL, "createObjectURL").mockImplementation((value) => { blob = value as Blob; return "blob:setup"; });
    spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { files.push({ name: this.download, blob }); });
    const { user, raiseFuel, openSave } = await openEditor();
    await raiseFuel();
    const { save, download, rename, acknowledge } = await openSave();
    await acknowledge();
    expect([save.disabled, download.disabled]).toEqual([true, false]);
    await rename("mine");
    await user.click(download);
    expect(files.map(({ name }) => name)).toEqual(["mine.svm"]);
    expect(fuelIn(new Uint8Array(await files[0]!.blob.arrayBuffer()))).toBe(96);
    expect(api.saves).toEqual([]);
  });
});
