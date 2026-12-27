import { renderWithQueries, screen, testQueryClient, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { DockWidget } from "../../ui/dock-widgets/DockWidget";
import { openSpectate } from "../support/spectate-session";
import { DATA } from "../support/workspace-dock";
import { replayDock } from "../support/workspace-session";

afterEach(() => {
  mock.restore();
  localStorage.clear();
});

test("the Data panel holds recorded values only, no section analysis", async () => {
  await openSpectate({ docked: [DATA] });
  expect(screen.getByText("Recorded values")).toBeDefined();
  expect(document.querySelector("[data-spectate-analytics]")).toBeNull();
});

test("the Corner phases page compares both laps in the section under the cursor", async () => {
  const { user, seek } = await openSpectate();
  await user.click(screen.getByRole("button", { name: "Corner phases" }));
  const widget = (id: string) => document.querySelector<HTMLElement>(`[data-spectate-analytics][data-analytics-widget="${id}"]`)!;
  const values = (id: string, row: string) => Array.from(widget(id).querySelectorAll(`[data-analytics-row="${row}"] [data-analytics-value]`), (value) => value.textContent);
  seek(1);
  expect(widget("apex").dataset.analyticsWindow).toBe("Turn 1");
  expect(within(widget("apex")).getByText("A − B")).toBeDefined();
  const first = values("apex", "min-speed");
  expect(first).toEqual([expect.stringMatching(/^\d+ (km\/h|mph)$/), expect.stringMatching(/^\d+ (km\/h|mph)$/), expect.stringMatching(/^[+−-]?\d+ (km\/h|mph)$/)]);
  expect(values("phases", "exit")[2]).toMatch(/^[+−]?\d+\.\d{3} s$/);
  seek(7);
  expect(widget("apex").dataset.analyticsWindow).toBe("Turn 2");
  expect(values("apex", "min-speed")).not.toEqual(first);
});

test("the Where time goes page follows the cursor from section to section", async () => {
  const { user, seek } = await openSpectate();
  await user.click(screen.getByRole("button", { name: "Where time goes" }));
  for (const name of ["Corner coach", "Pedals & wheel", "Gain and loss by section", "Grip gauge"]) expect(screen.getByRole("region", { name })).toBeDefined();
  const read = () => [document.querySelector("[data-dock-scope]")!, document.querySelector("[data-gain-loss-row='current']")!, document.querySelector("[data-coach-headline]")!].map((element) => element.textContent);
  seek(1);
  const [scope, section, coach] = read();
  expect(scope).toContain("Turn 1");
  expect(section).toContain("Turn 1");
  expect(coach).toMatch(/\S/);
  seek(7);
  expect(read()[0]).toContain("Turn 2");
  expect(read()[1]).toContain("Turn 2");
});

test("one lap on its own shows its section without a comparison", () => {
  const { pair, controller, segments } = replayDock({ single: true });
  const client = testQueryClient();
  client.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);
  controller.scrub(1);
  const { container } = renderWithQueries(<DockWidget pair={pair} segments={segments} snapshot={controller.getSnapshot()} widget="apex" />, client);
  expect(container.querySelector("section")!.dataset.analyticsWindow).toBe("Turn 1");
  const minimum = container.querySelectorAll("[data-analytics-row='min-speed'] [data-analytics-value]");
  expect(Array.from(minimum, (value) => value.textContent)).toEqual([expect.stringMatching(/^\d+ (km\/h|mph)$/)]);
  expect(screen.queryByText("A − B")).toBeNull();
});
