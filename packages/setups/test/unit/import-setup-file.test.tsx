import { answerRequests, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { ImportSetupFile } from "../../ui/setup-tune/ImportSetupFile";
import { openPage } from "../support/setups-page";

afterEach(() => mock.restore());

const cars = [{ id: "1", name: "Another car" }, { id: "7", name: "Ferrari 296 GT3" }];

for (const { gameId, gameLabel, expectedDir } of [
  { gameId: "acc", gameLabel: "ACC", expectedDir: "C:\\Users\\Me\\Documents\\Assetto Corsa Competizione\\Setups" },
  { gameId: "ac-evo", gameLabel: "AC EVO", expectedDir: "C:\\Users\\Me\\Saved Games\\ACE\\Car Setups" },
] as const) {
  test(`${gameLabel}: a missing setups folder names the place RaceIQ looked`, async () => {
    answerRequests({ "GET /api/tunes/setup-files": () => ({ baseDir: null, expectedDir, files: [], cars: [], trackOptions: [] }) });
    await openPage(() => <ImportSetupFile gameId={gameId} routePrefix={`/${gameId}`} gameLabel={gameLabel} cars={cars} />);
    expect((await screen.findByText(/could not find your/i)).textContent).toContain(`Could not find your ${gameLabel} Setups folder`);
    expect(screen.getByText(expectedDir)).toBeDefined();
  });
}

test("a setup from the game folder is imported for the car its folder names", async () => {
  const absolutePath = "C:\\Setups\\ferrari_296_gt3\\monza\\Quali.json";
  const calls = answerRequests({
    "GET /api/tunes/setup-files": () => ({
      baseDir: "C:\\Setups", expectedDir: "C:\\Setups", trackOptions: [], cars: [{ carId: "7", model: "ferrari_296_gt3", name: "Ferrari 296 GT3" }],
      files: [{ absolutePath, fileName: "Quali.json", carModel: "ferrari_296_gt3", trackName: "monza", modifiedAt: "2026-01-01T00:00:00Z" }],
    }),
    "POST /api/tunes/import-file": () => ({ id: 1 }),
  });
  const { user, at } = await openPage(() => <ImportSetupFile gameId="acc" routePrefix="/acc" gameLabel="ACC" cars={cars} />, "/acc/setups/import");
  await user.click(await screen.findByRole("button", { name: /Quali\.json/ }));
  await user.click(screen.getByRole("button", { name: m.import_import_setup() }));
  await waitFor(() => expect(at()).toBe("/acc/setups"));
  expect(calls.find(({ method }) => method === "POST")!.body).toEqual({ gameId: "acc", filePath: absolutePath, name: "Quali", author: "Me", carId: "7", category: "race" });
});
