import { answerRequests, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { SetupTuneBrowser } from "../../ui/setup-tune/SetupTuneBrowser";
import { Fm23TuneBrowser } from "../../ui/tune/fm23/Fm23TuneBrowser";
import { failure, openPage } from "../support/setups-page";

afterEach(() => mock.restore());

for (const { page, gameId, Page } of [
  { page: "Forza", gameId: "fm-2023", Page: Fm23TuneBrowser },
  { page: "ACC", gameId: "acc", Page: () => <SetupTuneBrowser gameId="acc" routePrefix="/acc" cars={[{ id: "2860", name: "Alpha GT" }]} /> },
]) {
  test(`${page}: confirming the deletion of a setup in use tells the server so, and the setup leaves the list`, async () => {
    let setups = [{ id: 1, gameId, name: "Linked setup", author: "Me", category: "circuit", carId: "2860", trackId: null, description: "", settings: {}, bestLapTime: null, lapStats: { lapCount: 0, tracks: [] } }];
    const calls = answerRequests({
      "GET /api/tunes": () => setups,
      "GET /api/catalog/tunes": () => [],
      "GET /api/tunes/1/usage": () => ({ sessions: [{ sessionId: 7, gameId, createdAt: "2026-01-02 10:00:00", laps: [{ id: 70, lapNumber: 1 }] }], assignments: [] }),
      "DELETE /api/tunes/1": ({ search }) => {
        if (search.get("confirmInUse") !== "true") return failure(409, "Setup is in use");
        setups = [];
        return { success: true };
      },
    });
    const { user } = await openPage(Page);
    await screen.findByRole("heading", { name: "Linked setup" });
    await user.click(screen.getAllByRole("button", { name: "Delete" })[0]!);
    const dialog = within(await screen.findByRole("dialog", { name: "Delete setup?" }));
    await dialog.findByText(/^Session 7/);
    await user.click(dialog.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(calls.filter(({ method }) => method === "DELETE").map(({ search }) => search.get("confirmInUse"))).toEqual(["true"]));
    await waitFor(() => expect(screen.queryAllByText("Linked setup")).toEqual([]));
  });
}
