import { act, answerRequests, fireEvent, screen, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { SessionImportModal } from "../../ui/SessionImportModal";
import { renderAt } from "../support/sessions-page";

initGameAdapters();
afterEach(() => { mock.restore(); });

const TARGETS = [{ gameId: "acc", displayName: "Assetto Corsa Competizione", routePrefix: "acc", carsEndpoint: "/api/acc/cars", limitations: [] }];

/** Drops a log on the import dialog of one game's sessions page. */
async function openMotec(gameId: GameId, routes: Parameters<typeof answerRequests>[0]) {
  const calls = answerRequests({
    "POST /api/laps/detect-import": { format: "motec", supported: true, gameIds: [], captureCount: 1, message: null },
    "GET /api/motec/targets": TARGETS, "GET /api/tunes": [], ...routes,
  });
  const { user } = await renderAt("/fm23/sessions", <SessionImportModal gameId={gameId} SetupImport={() => null} onClose={() => undefined} onImported={() => undefined} />, gameId);
  await act(async () => { fireEvent.drop(screen.getByRole("group", { name: "Import session data" }), { dataTransfer: { files: [new File([new Uint8Array([1])], "sample.ld")], types: ["Files"] } }); });
  await screen.findByRole("heading", { name: "Import MoTeC log" });
  const dialog = screen.getByRole("dialog");
  const choose = async (placeholder: string, option: string) => {
    await user.click(within(dialog).getByPlaceholderText(placeholder));
    await user.click(await screen.findByRole("option", { name: option }));
  };
  const attachMarkers = () => fireEvent.change(dialog.querySelector('input[accept=".ldx"]')!, { target: { files: [new File(["<LDX />"], "sample.ldx")] } });
  return { user, calls, dialog, choose, attachMarkers, field: (placeholder: string) => within(dialog).queryByPlaceholderText<HTMLInputElement>(placeholder), submit: () => within(dialog).getByRole<HTMLButtonElement>("button", { name: "Import" }) };
}

test("a MoTeC log dropped on ACC sessions stays an ACC import, and picking a car opens its setups", async () => {
  const { user, calls, dialog, choose, attachMarkers, field, submit } = await openMotec("acc", {
    "GET /api/acc/cars": [{ id: "31", name: "Ferrari 296 GT3 2023" }],
    "GET /api/tracks": [{ id: "2", name: "Brands Hatch", variant: "GP" }],
    "POST /api/laps/import-motec": () => Response.json({ error: "Log is empty" }, { status: 422 }),
  });
  expect(dialog.textContent).toContain("Assetto Corsa Competizione");
  expect(within(dialog).queryByText("Game")).toBeNull();
  expect(field("Pick a car first")!.disabled).toBe(true);
  await choose("Search cars...", "Ferrari 296 GT3 2023");
  expect(field("Search cars...")!.value).toBe("Ferrari 296 GT3 2023");
  expect(field("Search setups...")!.disabled).toBe(false);
  await choose("Search tracks...", "Brands Hatch (GP)");
  expect(submit().disabled).toBe(true);
  attachMarkers();
  await user.click(submit());
  expect(await screen.findByText("Log is empty")).toBeDefined();
  const body = calls.find((call) => call.path === "/api/laps/import-motec")!.body as FormData;
  expect(["gameId", "carId", "trackId"].map((name) => body.get(name))).toEqual(["acc", "31", "2"]);
});

test("a MoTeC log on F1 sessions searches cars and tracks without setups, and cannot be imported", async () => {
  const { user, dialog, choose, attachMarkers, field, submit } = await openMotec("f1-2025", {
    "GET /api/cars": [{ id: "1", name: "Ferrari" }, { id: "2", name: "F1 World" }],
    "GET /api/tracks": [{ id: "7", name: "Silverstone Circuit", variant: "Grand Prix" }, { id: "8", name: "Monza" }],
  });
  await user.type(field("Search cars...")!, "World");
  expect(screen.queryByRole("option", { name: "Ferrari" })).toBeNull();
  await user.click(await screen.findByRole("option", { name: "F1 World" }));
  await choose("Search tracks...", "Silverstone Circuit (Grand Prix)");
  expect(field("Search tracks...")!.value).toBe("Silverstone Circuit (Grand Prix)");
  expect(field("Search setups...")).toBeNull();
  expect(field("Pick a car first")).toBeNull();
  expect(dialog.textContent).toContain("MoTeC import is not supported for F1 2025 yet.");
  attachMarkers();
  expect(submit().disabled).toBe(true);
});
