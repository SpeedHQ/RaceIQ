import { act, answerRequests, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { GamesSection } from "../../ui/settings/GamesSection";
import { renderSettings, savedSettings } from "../support/settings-page";

initGameAdapters();
afterEach(() => mock.restore());

const INSTALLS = "/api/replay/game-installs";
const NOT_FOUND = { directory: null, source: null, detected: false };
const GAMES = ["fm-2023", "f1-2025", "acc", "ac-evo", "iracing", "lmu", "ams2"];

async function openGames(routes: Parameters<typeof answerRequests>[0] = {}, settings = savedSettings({ hiddenGames: [] })) {
  const calls = answerRequests({
    ...settings.routes,
    ...Object.fromEntries(GAMES.map((game) => [`GET ${INSTALLS}/${game}`, () => NOT_FOUND])),
    ...routes,
  });
  const { user } = renderSettings(<GamesSection />, settings.settings);
  await user.click(screen.getByRole("tab", { name: /^F1/ }));
  const f1 = within(screen.getByRole("tablist").parentElement!);
  const edit = async () => user.click(await f1.findByRole("button", { name: /^Edit/ }));
  return { user, calls, f1, edit, folder: () => f1.getByRole("textbox", { name: /install folder/ }) as HTMLInputElement };
}

test("every game with an install can change its folder, and its switch hides the game", async () => {
  const settings = savedSettings({ hiddenGames: [] });
  const { user, f1 } = await openGames({}, settings);
  const withFolder: string[] = [];
  for (const tab of screen.getAllByRole("tab")) {
    await user.click(tab);
    const edit = await screen.findByRole("button", { name: /^Edit .* install folder$/ }, { timeout: 300 }).catch(() => null);
    if (edit) withFolder.push(tab.title);
  }
  expect(withFolder).toHaveLength(7);
  expect(screen.queryByRole("tab", { name: /^GT7/ })).toBeNull();
  // Settings search focuses the tab of the game it found.
  act(() => screen.getByRole("tab", { name: /^F1/ }).focus());
  await waitFor(() => expect(screen.getByRole("switch", { name: "F1 2025" })).toBeDefined());
  expect(f1.getByRole("status").textContent).toBe("Not found");
  const visible = f1.getByRole("switch", { name: "F1 2025" });
  for (const [checked, hidden] of [["false", ["f1-2025"]], ["true", []]] as const) {
    await user.click(visible);
    await waitFor(() => expect(visible.getAttribute("aria-checked")).toBe(checked));
    expect(settings.settings.hiddenGames).toEqual([...hidden]);
  }
});

test("a refused folder is explained, a good one is shown, and automatic detection clears it", async () => {
  const good = { directory: "C:\\Games\\F1 25", source: "manual", detected: true };
  const { user, calls, f1, edit, folder } = await openGames({
    [`PUT ${INSTALLS}/f1-2025`]: ({ body }) => body?.directory === null ? NOT_FOUND
      : body?.directory === "C:\\Games" ? good
      : Response.json({ code: "INVALID_DIRECTORY" }, { status: 400 }),
  });
  await edit();
  const save = within(folder().closest("form")!).getByRole("button", { name: "Save" });
  expect((save as HTMLButtonElement).disabled).toBe(true);
  await user.type(folder(), "relative folder");
  await user.click(save);
  expect((await f1.findByRole("alert")).textContent).toContain("missing the expected game assets");
  expect(folder().value).toBe("relative folder");

  await user.clear(folder());
  await user.type(folder(), "C:\\Games");
  expect(f1.queryByRole("alert")).toBeNull();
  await user.click(save);
  await waitFor(() => expect(f1.getByRole("status").textContent).toBe("Found"));
  expect(f1.getByText("Manual")).toBeDefined();
  expect(folder().value).toBe(good.directory);

  await user.click(f1.getByRole("button", { name: "Use automatic detection" }));
  await waitFor(() => expect(f1.getByRole("status").textContent).toBe("Not found"));
  expect(folder().value).toBe("");
  expect(calls.findLast(({ method }) => method === "PUT")?.body).toEqual({ directory: null });
});

test("a chosen folder without the game any more stays visible and editable", async () => {
  const { f1, edit, folder } = await openGames({ [`GET ${INSTALLS}/f1-2025`]: () => ({ directory: "C:\\Games\\F1 25", source: "manual", detected: false }) });
  await waitFor(() => expect(f1.getByRole("status").textContent).toBe("Not found"));
  await edit();
  expect(f1.getByText("Manual")).toBeDefined();
  expect([folder().value, folder().disabled]).toEqual(["C:\\Games\\F1 25", false]);
});

test("a dashboard on another PC says why it shows no folder", async () => {
  const { f1 } = await openGames({ [`GET ${INSTALLS}/f1-2025`]: () => Response.json({ error: "local only" }, { status: 403 }) });
  await waitFor(() => expect(f1.getByRole("status").textContent).toBe("Install locations are available only on the local RaceIQ dashboard."));
  expect(f1.queryByRole("button", { name: /^Edit/ })).toBeNull();
});
