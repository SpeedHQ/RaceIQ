import { expect, test } from "@playwright/test";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { assertHealthySeededRoute } from "@raceiq/e2e-support/support/route-health";
import { SEEDED_GAME_CASES } from "@raceiq/e2e-support/support/seeded/cases";

import { card, expectTraits, settledOverview } from "./helpers";

const integer = (value: number) => Math.round(value).toLocaleString("en-US");

for (const game of SEEDED_GAME_CASES.filter(({ supportedFeatures }) => supportedFeatures.includes("driver"))) {
  test(`E1 ${game.name} Driver profile matches the overview API`, async ({ page, request }) => {
    const browserErrors = collectBrowserErrors(page);
    const overview = await settledOverview(request, game.gameId);
    const settings = (await (await request.get("/api/settings")).json()) as { unit: "metric" | "imperial" };

    await page.goto(`/${game.prefix}/driver`, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "Driver Profile" })).toBeVisible();
    await assertHealthySeededRoute(page);

    const career = page.getByRole("region", { name: "Career record" });
    const total = (label: string) => career.locator("dl > div").filter({ has: page.getByText(label, { exact: true }) }).locator("dd");
    await expect(total("laps recorded")).toHaveText(integer(overview.career.laps));
    await expect(total("circuits learned")).toHaveText(integer(overview.career.circuits));
    const minutes = Math.round(overview.career.drivenSeconds / 60);
    await expect(total("wheel time")).toHaveText(`${integer(Math.floor(minutes / 60))} h ${minutes % 60} min`);
    const { distanceMeters } = overview.career;
    await expect(total("distance driven")).toHaveText(
      distanceMeters === null ? "Unavailable" : settings.unit === "metric" ? `${integer(distanceMeters / 1000)} km` : `${integer(distanceMeters / 1609.34)} mi`,
    );
    await expectTraits(page, overview);

    await expect(card(page, "AI summary")).toContainText(/Last 90 days|Latest 30 laps/);
    await page.getByRole("button", { name: "Details" }).click();
    await expect(page.getByRole("heading", { name: "Run history" })).toBeVisible();

    await page.getByRole("button", { name: /^All .+ laps$/ }).click();
    await expect(page).toHaveURL(new RegExp(`/${game.prefix}/sessions(?:\\?.*)?$`));

    expect(browserErrors.errors, `unexpected ${game.gameId} Driver browser errors`).toEqual([]);
  });
}
