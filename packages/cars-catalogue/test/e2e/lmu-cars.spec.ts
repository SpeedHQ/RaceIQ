import { expect, test } from "@playwright/test";
import type { LMUCatalogueCar } from "../../contracts";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";

test("Le Mans Ultimate shelves list every car by maker and search by name and class", async ({ page, request }) => {
  const browserErrors = collectBrowserErrors(page);
  const response = await request.get("/api/cars", { headers: { "X-Game-Id": "lmu" } });
  expect(response.status()).toBe(200);
  const cars: LMUCatalogueCar[] = await response.json();
  await page.goto("/lmu/cars", { waitUntil: "domcontentloaded" });

  const shelves = page.getByTestId("logbook-shelves");
  await expect(shelves.getByRole("heading", { name: "All cars by maker", exact: true })).toBeVisible({ timeout: 20_000 });
  const makers = shelves.locator("button[aria-expanded]");
  const listedCars = async () => (await makers.locator("span:last-child").allInnerTexts()).reduce((total, count) => total + Number(count), 0);
  await expect.poll(listedCars).toBe(cars.length);

  const search = page.getByRole("searchbox", { name: "Search cars", exact: true });
  await search.fill("definitely-no-catalogue-car");
  await expect(makers).toHaveCount(0);
  await expect(shelves.getByText("No cars match this search.", { exact: true })).toBeVisible();

  const hypercars = cars.filter((car) => car.class === "HYPERCAR");
  expect(hypercars.length, "seeded catalog contains HYPERCAR").toBeGreaterThan(0);
  await search.fill("hypercar");
  await expect.poll(listedCars).toBeGreaterThanOrEqual(hypercars.length);
  expect(await listedCars()).toBeLessThan(cars.length);

  await search.fill(hypercars[0].name);
  const shelf = page.getByTestId("logbook-shelf");
  await expect(shelf.locator(":scope > div").first()).toBeVisible();
  await search.fill("");
  await expect.poll(listedCars).toBe(cars.length);
  expect(browserErrors.errors).toEqual([]);
});
