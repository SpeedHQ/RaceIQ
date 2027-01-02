import { expect, test } from "@playwright/test";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { startFixtureRelease } from "@raceiq/e2e-support/server/fixture-release";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";

const LMU_MAP = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0H10V10Z"/></svg>';

test("a new driver finishes the setup wizard and reaches the home page while the chosen games download", async ({ page }, testInfo) => {
  const release = await startFixtureRelease(testInfo.outputPath("release"), {
    lmu: { "tracks/spa_2023.track.svg": LMU_MAP },
    acc: { "tracks/spa.track.svg": LMU_MAP },
    "f1-2025": { "tracks/0.track.svg": LMU_MAP },
  });
  const holds = [release.hold("lmu"), release.hold("acc")];
  const finishDownloads = () => holds.forEach((finish) => finish());
  const server = await IsolatedServer.start(testInfo.outputPath("test-data-first-run"), { dashboardAccess: "new-install", onboardingComplete: false, env: release.env });
  try {
    // Installed games depend on the computer; here only Le Mans Ultimate is found.
    await page.route("**/api/replay/game-installs/*", (route) => {
      const detected = route.request().url().endsWith("/lmu");
      return route.fulfill({ json: { directory: detected ? "/games/lmu" : null, source: detected ? "automatic" : null, detected } });
    });
    // The optional 3D demo needs a GPU; the wizard does not.
    await page.route("**/demo-lap.json.gz", (route) => route.fulfill({ json: { frames: [] } }));
    const browserErrors = collectBrowserErrors(page);
    await page.goto(server.baseURL, { waitUntil: "domcontentloaded" });

    await page.getByRole("button", { name: "Get Started" }).click({ timeout: 30_000 });
    const stayOffline = page.getByRole("button", { name: /^Stay offline/ });
    const protection = page.getByRole("group", { name: "Password protection", exact: true });
    // Release builds have RaceIQ Online off, so their wizard starts at password protection.
    await expect(stayOffline.or(protection)).toBeVisible();
    if (await stayOffline.isVisible()) await stayOffline.click();
    await protection.getByRole("button", { name: "Continue without a password" }).click();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.getByLabel("Driver name").fill("Smoke Driver");
    let gamesChosen = false;
    for (const heading of ["What's your name?", "Which games do you play?", "Choose your steering wheel", "Which units do you use?", "Play a sound at each sector?", "Race Engineer", "Start RaceIQ when you log in?", "Automatic recording", "How should laps be saved?", "You're all set!"]) {
      await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
      if (heading === "Which games do you play?") {
        await expect(page.getByRole("switch", { name: "Le Mans Ultimate" })).toBeChecked();
        await expect(page.getByRole("switch", { checked: true })).toHaveCount(1);
        await page.getByRole("switch", { name: "Assetto Corsa Competizione" }).click();
        gamesChosen = true;
        expect(release.requests, "no download before the games are chosen").toEqual([]);
      } else if (gamesChosen) {
        await expect(page.getByText("Downloading track maps and car images. 0 of 2 games ready.")).toBeVisible();
        await expect.poll(() => release.requests.length, "the first download starts during the wizard").toBe(1);
      }
      await page.getByRole("button", { name: /^(Next|Skip for now|Finish)$/ }).click();
    }

    await expect(page.getByRole("heading", { name: "Latest Activity" })).toBeVisible();
    const settings = await page.request.get(`${server.apiURL}/api/settings`);
    expect(await settings.json()).toMatchObject({ driverName: "Smoke Driver", onboardingComplete: true, gamesChosen: true });
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    // The sidebar stays open over the page while the pointer is on it.
    await page.mouse.move(900, 400);
    await page.getByRole("navigation", { name: "Settings", exact: true }).getByRole("link", { name: "Updates", exact: true }).click();
    const packs = page.getByRole("region", { name: "Track maps and car images" });
    await expect(packs.getByRole("listitem")).toHaveCount(2);
    await expect(packs.getByRole("progressbar")).toHaveCount(1);
    finishDownloads();
    for (const name of ["Le Mans Ultimate", "Assetto Corsa Competizione"]) await expect(packs.getByRole("status").filter({ hasText: `${name}: Ready` })).toBeVisible();
    const map = await page.request.get(`${server.apiURL}/api/lmu-assets/tracks/spa_2023.track.svg`);
    expect(await map.text()).toBe(LMU_MAP);
    expect(release.requests.map((file) => file.replace(/-\d+\.\d+\.\d+\.zip$/, "")).sort()).toEqual(["raceiq-game-acc", "raceiq-game-lmu"]);
    expect(browserErrors.errors, "unexpected browser errors in the wizard").toEqual([]);
  } finally {
    finishDownloads();
    await server.stop();
    await release.close();
  }
});
