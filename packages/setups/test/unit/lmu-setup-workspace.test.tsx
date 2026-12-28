import { screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { lmuCarCatalog } from "@raceiq/game-lmu-metadata/catalog";
import { writeSVM } from "@raceiq/game-lmu-metadata/setups/svm";
import { LmuSetupWorkspace } from "../../ui/lmu/LmuSetupWorkspace";
import { NewLmuExperimentModal } from "../../ui/tunes/experiment/NewLmuExperimentModal";
import { LmuSetupContentModal } from "../../ui/tunes/SetupFilePicker";
import { LmuSetupApi, lmuCar, lmuFixture } from "../support/lmu-setup-api";
import { choose, openPage, pickFile } from "../support/setups-page";

afterEach(() => mock.restore());

const listed = (name: string) => screen.findByRole<HTMLInputElement>("checkbox", { name });

test("opening a listed setup leads to its own address", async () => {
  LmuSetupApi.install("Fuji/base.svm");
  const { user, at } = await openPage(LmuSetupWorkspace, "/lmu/setups");
  await user.click(await screen.findByRole("button", { name: /base\.svm/ }));
  await waitFor(() => expect(new URL(at(), "http://localhost").searchParams.get("path")).toBe("Fuji/base.svm"));
});

test("importing under a taken name keeps the choice, and another name opens the imported copy", async () => {
  const api = LmuSetupApi.install("base.svm");
  const { user, at } = await openPage(LmuSetupWorkspace, "/lmu/setups");
  await listed("base.svm");
  await user.click(screen.getByRole("button", { name: "Import" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Import Setup" }));
  const importButton = dialog.getByRole<HTMLButtonElement>("button", { name: "Import" });
  await pickFile(dialog.getByLabelText("Upload .svm"), user, "base.svm", lmuFixture);
  expect(await dialog.findByText(lmuCar.carName)).toBeDefined();
  expect(importButton.disabled).toBe(true);
  await choose(user, dialog.getByRole("combobox", { name: "Existing track folder" }), "Settings root");
  await user.click(importButton);
  expect((await dialog.findByRole("alert")).textContent).toContain("already exists");
  expect([...api.files.keys()]).toEqual(["base.svm"]);

  const name = dialog.getByLabelText("New setup filename");
  await user.clear(name);
  await user.type(name, "imported.svm");
  await user.click(importButton);
  await waitFor(() => expect(at()).toBe("/lmu/setups/edit?path=imported.svm"));
  expect(api.files.get("imported.svm")).toEqual(lmuFixture);
});

test("two setups compare by setting, and an explanation opens in the guide", async () => {
  const api = LmuSetupApi.install("base.svm", "third.svm");
  api.files.set("other.svm", writeSVM(lmuCar, [{ id: "REARWING.RWSetting", delta: 1 }, { id: "FRONTLEFT.PressureSetting", delta: 1 }]));
  const { user, at } = await openPage(LmuSetupWorkspace, "/lmu/setups");
  const compare = () => screen.queryByRole("button", { name: "Compare" });
  await user.click(await listed("base.svm"));
  expect(compare()).toBeNull();
  await user.click(await listed("other.svm"));
  await user.click(await listed("third.svm"));
  expect(compare()).toBeNull();
  await user.click(await listed("third.svm"));
  await user.click(compare()!);
  const dialog = within(await screen.findByRole("dialog", { name: "Compare" }));
  const wing = (await dialog.findByText("REARWING.RWSetting")).closest("tr")!.textContent;
  expect(wing).toContain("8.5 deg");
  expect(wing).toContain("8 (+1)");
  expect(dialog.getAllByRole("row")).toHaveLength(3);
  await user.click(within(dialog.getByText("FRONTLEFT.PressureSetting").closest("tr")!).getByRole("button", { name: "Parameter explanation" }));
  await waitFor(() => expect(at()).toBe("/lmu/setups/guides?parameter=pressure"));
});

test("an experiment about the car needs a saved setup of that car and track", async () => {
  const api = LmuSetupApi.install("Test track/base.svm", "Elsewhere/far.svm");
  api.tracks = ["Test track", "Elsewhere"].map((folder) => ({ folder, trackId: null, trackName: folder }));
  const created: number[] = [];
  const { user } = await openPage(() => <NewLmuExperimentModal onClose={() => {}} onCreated={(id) => created.push(id)} />);
  const dialog = within(await screen.findByRole("dialog", { name: "New experiment" }));
  const create = dialog.getByRole<HTMLButtonElement>("button", { name: "Create experiment" });
  expect(dialog.getByText("Choose a car and a track")).toBeDefined();
  await choose(user, dialog.getByRole("combobox", { name: "Track" }), "Test track");
  await user.click(dialog.getByRole("combobox", { name: "Car" }));
  await user.click(await screen.findByRole("option", { name: lmuCarCatalog.find(({ id }) => id === lmuCar.carId)!.name }));
  expect(create.disabled).toBe(true);
  await user.click(dialog.getByRole("combobox", { name: "Base setup" }));
  expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual(["base.svm · Test track"]);
  await user.click(screen.getByRole("option"));
  expect(create.disabled).toBe(false);
  await user.click(create);
  await waitFor(() => expect(created).toEqual([9]));
  expect(api.calls.at(-1)!.body).toMatchObject({ gameId: "lmu", carId: lmuCar.carId, trackId: null, trackName: "Test track", baseSetupPath: "Test track/base.svm", focus: "car" });
});

test("the setup of a version is shown with its values, read-only", async () => {
  LmuSetupApi.install("base.svm");
  await openPage(() => <LmuSetupContentModal path="base.svm" fileName="base.svm" onClose={() => {}} />);
  const contents = within(await screen.findByRole("dialog", { name: "base.svm" }));
  expect((await contents.findByRole("region", { name: "Suspension" })).textContent).toContain("Spring rate, front left");
  expect(contents.queryByRole("spinbutton")).toBeNull();
});
