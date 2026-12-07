import { expect, test } from "@playwright/test";
import { collectBrowserErrors } from "../../../../playwright/tests/support/browser-errors";
import { SEEDED_GAME_CASES } from "../../../../playwright/tests/support/seeded/cases";


const CAR_CAPABILITY = {
  "fm-2023": { catalog: "forza", search: true, compare: true, classFilter: true, drivetrainFilter: true },
  "f1-2025": { catalog: "f1", viewModes: true },
  acc: { catalog: "acc", classFilter: true },
  "ac-evo": { catalog: "ac-evo", classFilter: true },
  iracing: { catalog: "iracing", search: true, categoryFilter: true },
} as const;

for (const game of SEEDED_GAME_CASES) {
  test(`${game.name} cars expose explicit catalog interactions`, async ({ page }) => {
    const browserErrors = collectBrowserErrors(page);
    const capability = CAR_CAPABILITY[game.gameId];
    await page.goto(`/${game.prefix}/cars`, { waitUntil: "domcontentloaded" });

    if (capability.catalog === "forza") {
      const search = page.getByPlaceholder("Search name, division, engine...");
      await expect(search).toBeVisible({ timeout: 20_000 });
      await search.fill("definitely-no-seeded-car");
      await expect(page.getByText("No cars match filters", { exact: true })).toBeVisible();
      await search.fill("");
      await page.getByRole("button", { name: "RWD", exact: true }).click();
      await expect(page.getByRole("button", { name: "RWD", exact: true })).toHaveClass(/bg-app-accent\/20/);
      const cards = page.locator('[role="button"]').filter({ has: page.locator('input[type="checkbox"]') });
      await expect(cards.first()).toBeVisible();
      await cards.first().focus();
      await cards.first().press("Enter");
      const detail = page.getByRole("dialog");
      await expect(detail).toBeVisible();
      const model3d = detail.getByTitle("View 3D model");
      if (await model3d.count()) {
        await expect(model3d).toBeVisible();
        await expect(page).toHaveURL(/\/cars$/);
      }
      await detail.getByRole("button", { name: "Close" }).click();
      await cards.nth(0).locator('input[type="checkbox"]').check();
      await cards.nth(1).locator('input[type="checkbox"]').check();
      await page.getByRole("button", { name: "Compare (2)" }).click();
      await expect(page.getByRole("heading", { name: "Compare Cars" })).toBeVisible();
      await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
      await page.getByRole("button", { name: "Clear" }).click();
      await page.getByTitle("Table view").click();
      const piHeader = page.getByRole("columnheader", { name: "PI" });
      await piHeader.click();
      await expect(piHeader).toHaveAttribute("aria-sort", /ascending|descending/);
      await expect(page.locator("tbody tr").first()).toBeVisible();
      await page.getByTitle("Grid view").click();
    } else if (capability.catalog === "f1") {
      await expect(page.getByRole("heading", { name: "Power Unit Suppliers" })).toBeVisible();
      await page.getByTitle("Table view").click();
      await expect(page.locator("tbody tr").first()).toBeVisible();
      await page.getByTitle("Grid view").click();
      await expect(page.getByRole("img", { name: "Red Bull Racing RB21" })).toBeVisible();
    } else if (capability.catalog === "iracing") {
      const search = page.getByPlaceholder("Search name, division, engine...");
      await expect(search).toBeVisible({ timeout: 20_000 });
      await search.fill("definitely-no-seeded-car");
      await expect(page.getByText("No cars match filters", { exact: true })).toBeVisible();
      await search.fill("");
      const categorySelect = page.getByLabel(/All categories/i);
      await categorySelect.click();
      const categoryOption = page.getByRole("option").nth(1);
      await expect(categoryOption).toBeVisible();
      const selectedCategory = (await categoryOption.innerText()).trim();
      await categoryOption.click();
      await expect(categorySelect).toHaveValue(selectedCategory);
      const response = await page.request.get("/api/cars", { headers: { "X-Game-Id": game.gameId } });
      expect(response.ok()).toBe(true);
      const cars = await response.json() as { name: string; category: string }[];
      const sportsCars = cars.filter((car) => car.category === "sports_car");
      expect(sportsCars.length).toBeGreaterThan(0);
      expect(sportsCars.length).toBeLessThan(cars.length);
      const category = page.getByRole("combobox", { name: "All categories", exact: true });
      await category.click();
      await page.getByRole("option", { name: `Sports Car (${sportsCars.length})`, exact: true }).click();
      await expect(category).toHaveValue(`Sports Car (${sportsCars.length})`);
      await expect.poll(async () => (await page.locator("main article h2").allTextContents()).sort())
        .toEqual(sportsCars.map((car) => car.name).sort());
      await category.click();
      await page.getByRole("option", { name: `All categories (${cars.length})`, exact: true }).click();
      await expect(page.locator("main article")).toHaveCount(cars.length);
    } else {
      const category = page.locator("button[data-catalog-category]").first();
      await expect(category).toBeVisible({ timeout: 20_000 });
      await category.click();
      await expect(category).toHaveAttribute("aria-pressed", "true");
    }
    expect(browserErrors.errors, `${game.name} cars browser errors`).toEqual([]);
  });
}

test("Le Mans Ultimate cars preserve search and class filtering through the real API", async ({ page, request }) => {
  const browserErrors = collectBrowserErrors(page);
  const response = await request.get("/api/cars", { headers: { "X-Game-Id": "lmu" } });
  expect(response.status()).toBe(200);
  const cars: LMUCatalogueCar[] = await response.json();
  await page.goto("/lmu/cars", { waitUntil: "domcontentloaded" });
  const cards = page.getByRole("button", { name: /.+/ }).filter({ has: page.locator("h2") });
  const search = page.getByRole("searchbox");
  await expect(search).toBeVisible();
  await expect(cards).toHaveCount(cars.length);
  await search.fill("definitely-no-catalogue-car");
  await expect(cards).toHaveCount(0);
  await search.fill("");
  await expect(cards).toHaveCount(cars.length);
  const category = page.locator("button[data-catalog-category]").first();
  await expect(category).toBeVisible();
  const carClass = await category.getAttribute("data-catalog-category");
  await category.click();
  await expect(category).toHaveAttribute("aria-pressed", "true");
  await expect(cards).toHaveCount(cars.filter((car) => car.class === carClass).length);
  await category.click();
  await expect(category).toHaveAttribute("aria-pressed", "false");
  await expect(cards).toHaveCount(cars.length);
  const tireClasses = [
    { name: "HYPERCAR", compounds: ["soft", "medium", "hard"] },
    { name: "LMP2", compounds: ["soft", "medium"] },
    { name: "GT3", compounds: ["medium"] },
  ];
  for (const { name, compounds } of tireClasses) {
    const car = cars.find((candidate) => candidate.class === name);
    expect(car, `seeded catalog contains ${name}`).toBeDefined();
    const card = cards.filter({ has: page.locator(`h2:text-is("${car!.name}")`) });
    await expect(card.locator("[data-tire-compound]")).toHaveCount(compounds.length + 1);
    for (const compound of compounds) {
      await expect(card.locator(`[data-tire-compound="${compound}"]`)).toHaveCount(1);
    }
    await expect(card.locator('[data-tire-compound="wet"]')).toHaveCount(1);
    await card.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(`Dry compounds for ${name}: ${compounds.join(", ")}. Wet tires available separately. Track availability may vary.`);
    await expect(dialog.locator("tbody tr")).toHaveCount(compounds.length + 1);
    await expect(dialog.locator("tbody tr").last().locator("th")).toContainText("wet");
    await expect(dialog.locator('tbody tr').last().locator('th [data-tire-compound="wet"]')).toHaveCount(1);
    await expect(dialog.locator("tbody tr").last().locator("td")).toHaveText("-");
    for (const compound of compounds) {
      await expect(dialog.locator(`tbody [data-tire-compound="${compound}"]`)).toHaveCount(1);
    }
    await expect(dialog).toContainText("Temperature rows below use the LMU tire temperature guide.");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }
  const unknownCar = cars.find((car) => car.class === "LMP3");
  expect(unknownCar, "seeded catalog contains an unmapped LMP3 class").toBeDefined();
  const unknownCard = cards.filter({ has: page.locator(`h2:text-is("${unknownCar!.name}")`) });
  await expect(unknownCard).toContainText("Class-level dry compounds unknown");
  await expect(unknownCard.locator("[data-tire-compound]")).toHaveCount(1);
  await expect(unknownCard.locator('[data-tire-compound="wet"]')).toHaveCount(1);
  await unknownCard.click();
  const unknownDialog = page.getByRole("dialog");
  await expect(unknownDialog).toContainText(`Class-level dry compounds unknown for ${unknownCar!.class}. Wet tires available separately. Track availability may vary.`);
  await expect(unknownDialog.locator("tbody tr")).toHaveCount(1);
  await expect(unknownDialog.locator("tbody tr th")).toContainText("wet");
  await expect(unknownDialog.locator('tbody tr th [data-tire-compound="wet"]')).toHaveCount(1);
  await expect(unknownDialog.locator("tbody tr td")).toHaveText("-");
  await page.keyboard.press("Escape");
  await expect(unknownDialog).toBeHidden();

  const paceCar = cars.find((car) => car.class === "PACECAR");
  expect(paceCar, "seeded catalog contains a PACECAR class").toBeDefined();
  const paceCard = cards.filter({ has: page.locator(`h2:text-is("${paceCar!.name}")`) });
  await expect(paceCard.locator('[data-tire-compound="wet"]')).toHaveCount(0);
  await expect(paceCard).toContainText("Wet tires unavailable");
  await paceCard.click();
  const paceDialog = page.getByRole("dialog");
  await expect(paceDialog).toContainText("Wet tires unavailable.");
  await expect(paceDialog).not.toContainText("Wet tires available");
  await expect(paceDialog.locator("tbody tr")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(paceDialog).toBeHidden();
  const lmp3Card = cards.filter({ has: page.locator(`h2:text-is("${unknownCar!.name}")`) });
  await expect(lmp3Card.locator('[data-tire-compound="wet"]')).toHaveCount(1);
  await lmp3Card.click();
  const lmp3Dialog = page.getByRole("dialog");
  await expect(lmp3Dialog).toContainText("Wet tires available separately.");
  await page.keyboard.press("Escape");
  await expect(lmp3Dialog).toBeHidden();
  expect(browserErrors.errors).toEqual([]);
});
