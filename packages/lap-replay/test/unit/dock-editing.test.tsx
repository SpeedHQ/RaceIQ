import { screen, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { AI, CAR, DATA, INSIGHTS, TELEMETRY, card, drag, openWorkspace, ownPage, settingsServer, titleBar } from "../support/workspace-dock";

beforeEach(() => localStorage.clear());
afterEach(() => { mock.restore(); });

test("outside edit mode every docked panel has its own title bar, only AI has a toggle and a drag moves nothing", async () => {
  const server = settingsServer(ownPage([TELEMETRY, DATA]));
  const page = await openWorkspace(server);
  expect(page.columns()).toEqual([[TELEMETRY], [DATA]]);
  for (const [id, label] of [[TELEMETRY, "Telemetry"], [DATA, "Data"]] as const) {
    expect(within(page.section(id)!).getByText(label)).toBeDefined();
    expect(page.section(id)!.contains(titleBar(id))).toBe(true);
  }
  expect(page.toggles()).toEqual([AI]);
  expect(screen.queryByText("AI Analysis content")).toBeNull();
  await drag(titleBar(DATA), titleBar(TELEMETRY));
  await drag(titleBar(DATA), page.section(TELEMETRY)!, { at: 0.8 });
  expect(page.columns()).toEqual([[TELEMETRY], [DATA]]);
  expect(server.saves).toEqual([]);
});

test("panels added, dropped and removed while editing are saved together on Done and open in another browser", async () => {
  const server = settingsServer(ownPage([TELEMETRY, INSIGHTS]));
  const page = await openWorkspace(server);
  await page.run("Edit dock");
  expect(page.toggles()).toEqual([]);
  expect(page.cards()).toEqual([CAR, DATA]);
  await page.press("Add Data");
  expect(page.cards()).toEqual([CAR]);
  expect(await drag(card(CAR), page.section(TELEMETRY)!, { at: 0.8 })).toBe("below");
  expect(page.columns()).toEqual([[TELEMETRY, CAR], [INSIGHTS], [DATA]]);
  await page.press("Remove Insights");
  expect(page.section(INSIGHTS)).toBeNull();
  expect(page.cards()).toEqual([INSIGHTS]);
  expect(server.saves).toEqual([]);

  await page.press("Done");
  expect(page.catalog()).toBeNull();
  expect(server.saves).toHaveLength(1);
  expect(server.saved()!.docked!.toSorted()).toEqual([CAR, DATA, TELEMETRY]);
  const other = await page.reload({ freshBrowser: true });
  expect(other.columns()).toEqual([[TELEMETRY, CAR], [DATA]]);
});

test("Escape asks before dropping changes; Discard restores the saved dock and writes nothing", async () => {
  const server = settingsServer(ownPage([TELEMETRY]));
  const page = await openWorkspace(server);
  await page.run("Edit dock");
  await page.press("Add Data");
  await page.user.keyboard("{Escape}");
  const prompt = within(page.prompt()!);
  expect(prompt.getByRole("button", { name: "Keep editing" })).toBe(document.activeElement as HTMLElement);
  await page.user.keyboard("{Escape}");
  expect(page.prompt()).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
  expect(page.columns()).toEqual([[TELEMETRY], [DATA]]);

  await page.press("Cancel");
  await page.press("Keep editing");
  expect(page.columns()).toEqual([[TELEMETRY], [DATA]]);
  await page.press("Cancel");
  await page.press("Discard");
  expect(page.catalog()).toBeNull();
  expect(page.columns()).toEqual([[TELEMETRY]]);
  expect(server.saves).toEqual([]);
});
