import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { builtInCatalogFiles } from "@raceiq/e2e-support/server/catalog-pack";
import { startFixtureRelease } from "@raceiq/e2e-support/server/fixture-release";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";

const TRACK_ID = "bahrainwec_2023/bahrainwec";
const RENAMED = "Renamed Bahrain Circuit";

test("a track renamed in an installed pack shows its new name when starting an experiment", async ({ page }, testInfo) => {
  const files = builtInCatalogFiles("lmu");
  const catalog = JSON.parse(files["catalog/tracks.json"]!) as { tracks: { id: string; name: string }[] };
  catalog.tracks.find(({ id }) => id === TRACK_ID)!.name = RENAMED;
  files["catalog/tracks.json"] = JSON.stringify(catalog);

  const release = await startFixtureRelease(testInfo.outputPath("release"), { lmu: files });
  const dataDir = testInfo.outputPath("test-data-game-data");
  for (const [path, content] of Object.entries(files)) {
    const file = join(dataDir, "asset-packs", "lmu", release.version, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  const server = await IsolatedServer.start(dataDir, { env: release.env });
  try {
    // The dialog lists the web app's own copy of the catalog, not a track request.
    await page.goto(`${server.baseURL}/lmu/experiments`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Create experiment" }).click({ timeout: 30_000 });
    await page.getByRole("dialog", { name: "New experiment" }).getByRole("combobox", { name: "Track" }).click();
    await expect(page.getByRole("option", { name: RENAMED })).toBeVisible();
  } finally {
    await server.stop();
    await release.close();
  }
});
