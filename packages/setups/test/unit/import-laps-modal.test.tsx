import { answerRequests, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ExperimentVersion } from "../../contracts";
import { ImportLapsModal } from "../../ui/tunes/ImportLapsModal";
import { failure, openPage } from "../support/setups-page";

afterEach(() => mock.restore());

const laps = [
  { id: 1, lapTime: 83.456, isValid: true, tuneName: "Monza Low Drag", createdAt: "2026-03-04 10:00:00", setupFingerprint: "a", setupSummary: "Wing 5" },
  { id: 2, lapTime: 84.5, isValid: false, tuneName: "Monza Low Drag", createdAt: "2026-03-04 10:02:00", setupFingerprint: "a", setupSummary: "Wing 5" },
  { id: 3, lapTime: 90.125, isValid: true, tuneName: "Wet", createdAt: "2025-11-20 18:30:00", setupFingerprint: "b", setupSummary: "Wing 9" },
  { id: 4, lapTime: 0, isValid: false, createdAt: "2025-11-20 18:32:00", setupFingerprint: null, setupSummary: null },
];
const TIMES = ["1:23.456", "1:24.500", "1:30.125", "—"];

async function openModal({ gameId = "acc", history = () => laps, importReply = () => ({ importedIds: [] }) }: { gameId?: GameId; history?: () => unknown; importReply?: () => unknown } = {}) {
  const calls = answerRequests({
    "GET /api/experiments/5/importable-laps": history,
    "POST /api/experiments/5/import-laps": importReply,
  });
  const onClose = mock(() => {});
  const versions = [{ id: 7, label: "v2" } as ExperimentVersion];
  const { user, queryClient } = await openPage(() => <ImportLapsModal gameId={gameId} sessionId={5} tests={versions} onClose={onClose} />);
  const dialog = within(await screen.findByRole("dialog"));
  const button = (name: string | RegExp) => dialog.getByRole<HTMLButtonElement>("button", { name });
  const row = (time: string) => dialog.getByRole<HTMLInputElement>("checkbox", { name: new RegExp(`^${time}`) });
  const shown = () => TIMES.filter((time) => dialog.queryByText(time, { exact: true }));
  const search = async (text: string) => {
    const field = dialog.getByRole("searchbox");
    await user.clear(field);
    if (text) await user.type(field, text);
  };
  const submitted = () => calls.filter((call) => call.method === "POST").map(({ body }) => body);
  return { user, queryClient, dialog, button, row, shown, search, submitted, onClose };
}

test("search matches the shown lap time, tune and date in any case, together with validity", async () => {
  const { user, dialog, button, shown, search } = await openModal();
  await dialog.findByText("1:23.456");
  expect(shown()).toEqual(TIMES);
  await search("1:30.1");
  expect(shown()).toEqual(["1:30.125"]);
  await search("  low DRAG ");
  expect(shown()).toEqual(["1:23.456", "1:24.500"]);
  await user.click(button("Invalid"));
  expect(shown()).toEqual(["1:24.500"]);
  await search("");
  expect(shown()).toEqual(["1:24.500", "—"]);
  await user.click(button("Valid"));
  expect(shown()).toEqual(["1:23.456", "1:30.125"]);
  await user.click(button("All"));
  await search(new Date("2025-11-20T18:30:00Z").toLocaleString().replace(/\s/g, " "));
  expect(shown()).toEqual(["1:30.125"]);
});

test("filters without a match say so, disable bulk selection and can be cleared", async () => {
  const { user, dialog, button, shown, search } = await openModal();
  await dialog.findByText("1:23.456");
  await user.click(button("Valid"));
  await search("no such tune");
  expect(dialog.getByText("No laps match these filters.")).toBeDefined();
  expect(dialog.queryByText(/No unattached laps/)).toBeNull();
  expect(button("Select visible").disabled).toBe(true);
  await user.click(button("Clear filters"));
  expect(shown()).toEqual(TIMES);
  expect(button("All").getAttribute("aria-pressed")).toBe("true");
});

test("an empty history is not reported as filters without a match", async () => {
  const { dialog } = await openModal({ history: () => [] });
  await dialog.findByText(/No unattached laps/);
  expect(dialog.queryByText("No laps match these filters.")).toBeNull();
  expect(dialog.queryByRole("searchbox")).toBeNull();
});

test("a failed load shows only its own error", async () => {
  const { dialog } = await openModal({ history: () => failure(500, "Database is busy") });
  expect((await dialog.findByRole("alert")).textContent).toBe("Could not load importable laps.");
  expect(dialog.queryByText("No laps match these filters.")).toBeNull();
  expect(dialog.queryByText(/No unattached laps/)).toBeNull();
});

test("bulk selection changes visible laps only and hidden selected laps are imported into the chosen version", async () => {
  const { user, dialog, button, row, search, submitted, onClose } = await openModal();
  await dialog.findByText("1:23.456");
  await user.click(row("1:30.125"));
  await search("low drag");
  expect(dialog.getByText("1 selected")).toBeDefined();
  await user.click(button("Select visible"));
  expect(dialog.getByText("3 selected")).toBeDefined();
  await user.click(button("Deselect visible"));
  expect(dialog.getByText("1 selected")).toBeDefined();
  await user.click(row("1:24.500"));
  await user.selectOptions(dialog.getByRole("combobox"), "7");
  await user.click(button("Import 2 lap(s)"));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(submitted()).toEqual([{ lapIds: [2, 3], experimentVersionId: 7 }]);
});

test("F1 groups follow the filters, and their toggles leave hidden laps of the same setup alone", async () => {
  const { user, dialog, button, row, shown, submitted, onClose } = await openModal({ gameId: "f1-2025" });
  await dialog.findByText("1:23.456");
  await user.click(row("1:24.500"));
  await user.click(button("Valid"));
  expect(dialog.queryByText("Unknown setup")).toBeNull();
  const group = () => dialog.getByRole<HTMLInputElement>("checkbox", { name: /^Wing 5/ });
  expect(group().checked).toBe(false);
  await user.click(group());
  expect(dialog.getByText("2 selected")).toBeDefined();
  await user.click(group());
  expect(dialog.getByText("1 selected")).toBeDefined();
  await user.click(group());
  await user.click(button("Ungroup"));
  expect(dialog.queryByText("Wing 5")).toBeNull();
  expect(shown()).toEqual(["1:23.456", "1:30.125"]);
  expect([row("1:23.456").checked, row("1:30.125").checked]).toEqual([true, false]);
  await user.click(button("Group by setup"));
  expect(group().checked).toBe(true);
  await user.click(button("Import 2 lap(s)"));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(submitted()).toEqual([{ lapIds: [1, 2], experimentVersionId: null }]);
});

test("a selected lap that is gone after a refetch is no longer counted or imported", async () => {
  let current = laps;
  const { user, queryClient, dialog, button, row, search, submitted, onClose } = await openModal({ history: () => current });
  await dialog.findByText("1:23.456");
  await user.click(row("1:23.456"));
  await user.click(row("1:30.125"));
  await search("low drag");
  expect(dialog.getByText("2 selected")).toBeDefined();
  current = laps.filter(({ id }) => id !== 1);
  await queryClient.invalidateQueries({ queryKey: ["experiment-importable-laps", 5] });
  expect(await dialog.findByText("1 selected")).toBeDefined();
  await user.click(button("Import 1 lap(s)"));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(submitted()).toEqual([{ lapIds: [3], experimentVersionId: null }]);
});

test("a failed import keeps the selection, filters and target version", async () => {
  const { user, dialog, button, row, shown, search, onClose } = await openModal({ importReply: () => failure(409, "Laps already attached") });
  await dialog.findByText("1:23.456");
  await user.click(row("1:30.125"));
  await user.selectOptions(dialog.getByRole("combobox"), "7");
  await search("low drag");
  await user.click(button("Invalid"));
  await user.click(button("Import 1 lap(s)"));
  expect(await dialog.findByText("Laps already attached")).toBeDefined();
  expect(onClose).not.toHaveBeenCalled();
  expect(shown()).toEqual(["1:24.500"]);
  expect(dialog.getByText("1 selected")).toBeDefined();
  expect(dialog.getByRole<HTMLSelectElement>("combobox").value).toBe("7");
});
