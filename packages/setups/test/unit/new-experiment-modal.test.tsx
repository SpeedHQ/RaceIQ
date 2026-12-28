import { answerRequests, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { NewExperimentModal } from "../../ui/tunes/experiment/NewExperimentModal";
import { startFiles } from "../support/experiment-start";
import { choose, failure, openPage, pickFile } from "../support/setups-page";

afterEach(() => mock.restore());

const contents: Record<string, object> = { [btoa("mustang")]: { carName: "Mustang GT3", carModel: "ks_mustang" }, [btoa("formula")]: { carName: "Formula One", carModel: "ks_f1" } };
const placedPath = "C:\\Setups\\Formula One\\Brands Hatch\\race.carsetup";

async function openModal(tunes: object[] = []) {
  const calls = answerRequests({
    "GET /api/tunes/setup-files": () => startFiles,
    "GET /api/tunes": () => tunes,
    "POST /api/tunes/inspect-carsetup": ({ body }) => contents[body!.contentBase64] ?? failure(400, "Not a setup"),
    "POST /api/tunes/place-setup": () => ({ absolutePath: placedPath, carModel: "Formula One", trackName: "Brands Hatch", fileName: "race.carsetup", placed: true }),
    "POST /api/experiments": () => ({ id: 9, headVersionId: 31 }),
  });
  const created: number[] = [];
  const { user } = await openPage(() => <NewExperimentModal gameId="ac-evo" onClose={() => {}} onCreated={(id) => created.push(id)} />);
  const modal = await screen.findByRole("dialog", { name: "New experiment" });
  const dialog = within(modal);
  const create = dialog.getByRole<HTMLButtonElement>("button", { name: "Create experiment" });
  const pickCar = (name: RegExp) => choose(user, dialog.getByRole("combobox", { name: "Car" }), name);
  expect(create.disabled).toBe(true);
  expect(dialog.getByText("Choose a car and a track")).toBeDefined();
  await pickCar(/Formula One/);
  await choose(user, dialog.getByRole("combobox", { name: "Track and layout" }), "Brands Hatch Indy");
  return { user, calls, created, dialog, create, pickCar, drop: (name: string, content: string) => pickFile(modal.querySelector<HTMLInputElement>('input[type="file"]')!, user, name, content) };
}

test("a library setup typed by hand has no game file, so it cannot start an experiment", async () => {
  const { user, dialog, create } = await openModal([{ id: 3, name: "Typed by hand", carId: "f1", settings: {}, gameFile: "not-exportable" }]);
  await user.click(dialog.getByRole("radio", { name: /RaceIQ library/ }));
  await choose(user, dialog.getByRole("combobox", { name: "RaceIQ library" }), "Typed by hand");
  expect(create.disabled).toBe(true);
  expect(dialog.getByText("Typed in by hand, so there is no game file")).toBeDefined();
});

test("a dropped file must be readable and for the chosen car, and a new car forgets it", async () => {
  const { dialog, create, pickCar, drop } = await openModal();
  await drop("broken.carsetup", "not a setup");
  expect((await dialog.findByRole("alert")).textContent).toBe("Couldn't read that .carsetup file.");
  await drop("mustang.carsetup", "mustang");
  await waitFor(() => expect(dialog.getByRole("alert").textContent).toBe("This setup is for the Mustang GT3, not this experiment's car."));
  await drop("race.carsetup", "formula");
  expect(await dialog.findByText("race.carsetup")).toBeDefined();
  expect(dialog.queryByRole("alert")).toBeNull();
  expect([create.disabled, dialog.getByRole<HTMLInputElement>("radio", { name: /Setup file/ }).checked]).toEqual([false, true]);
  await pickCar(/Mustang GT3/);
  expect(dialog.queryByText("race.carsetup")).toBeNull();
  expect(dialog.getByRole<HTMLInputElement>("radio", { name: /Setup file/ }).checked).toBe(false);
});

test("a dropped file is copied into the game and becomes the base of the experiment", async () => {
  const { user, calls, created, dialog, create, drop } = await openModal();
  await drop("race.carsetup", "formula");
  await dialog.findByText("race.carsetup");
  await user.click(create);
  await waitFor(() => expect(created).toEqual([9]));
  const sent = (path: string) => calls.filter((call) => call.method === "POST" && call.path === path).map(({ body }) => body);
  expect(sent("/api/tunes/place-setup")).toEqual([{ gameId: "ac-evo", carName: "Formula One", trackName: "Brands Hatch", fileName: "race.carsetup", contentBase64: btoa("formula") }]);
  expect(sent("/api/experiments")).toEqual([{ gameId: "ac-evo", name: "Formula One @ Brands Hatch Indy", carId: "f1", trackId: "indy", carName: "Formula One", trackName: "Brands Hatch", baseSetupPath: placedPath, focus: "car" }]);
});
