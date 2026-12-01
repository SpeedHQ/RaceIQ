import { expect, test, type Locator } from "@playwright/test";
import { getSeededLapMeta } from "../../../../../playwright/tests/support/seeded/laps";

test("align from the library and apply only to reviewed cars", async ({
  page,
  request,
  context,
}) => {
  const fm = await getSeededLapMeta(request, "fm-2023"),
    acc = await getSeededLapMeta(request, "acc");
  const fmCars = (await (
    await request.get("/api/cars", { headers: { "X-Game-Id": "fm-2023" } })
  ).json()) as { id: string; name: string }[];
  const accCars = (await (await request.get("/api/acc/cars")).json()) as {
    id: number;
    name: string;
  }[];
  const name = fmCars.find((c) => String(c.id) === String(fm.carId))!.name,
    second = accCars.find((c) => String(c.id) === String(acc.carId))!.name;
  const model = "McLaren MCL39";
  const row = page
    .getByRole("listitem")
    .filter({ has: page.getByText(model, { exact: true }) });
  const combo = (name: string | RegExp) =>
    page.getByRole("combobox", { name, exact: typeof name === "string" });
  async function search(el: Locator, text: string) {
    await el.click();
    await el.fill(text);
    await expect(page.getByRole("option").first()).toBeVisible();
    await el.press("ArrowDown");
    await el.press("Enter");
  }
  await page.goto("/car-models", { waitUntil: "domcontentloaded" });
  await row.getByRole("button", { name: "Align model" }).click();
  await expect(page).toHaveURL(/car-models\/align/);
  await expect(combo("Game")).toHaveCount(0);
  await expect(combo("Car")).toHaveCount(0);
  await expect(combo("Car model")).toHaveValue(model);
  const save = page.getByRole("button", { name: "Use for this car" });
  await expect(
    page.getByRole("button", {
      name: "Apply to selected cars (0)",
      exact: true,
    }),
  ).toBeDisabled();
  const views = ["Top", "Side", "Front"].map((name) =>
    page.getByRole("group", { name, exact: true }),
  );
  async function drag(el: Locator, dx: number, dy: number) {
    await el.scrollIntoViewIfNeeded();
    const box = (await el.boundingBox())!;
    const x = box.x + box.width / 2,
      y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 4 });
    await page.mouse.up();
  }
  for (const v of views) await expect(v).toBeVisible();
  const desktopTop = (await views[0]!.boundingBox())!,
    desktopSide = (await views[1]!.boundingBox())!;
  expect(desktopSide.y).toBeGreaterThanOrEqual(
    desktopTop.y + desktopTop.height - 1,
  );
  await expect(page.getByText(/Model loaded ·/)).toBeVisible();
  await page.getByLabel("Main camera").selectOption("orbit");
  await expect(page.getByRole("group", { name: "3D orbit" })).toBeVisible();
  const orbit = page.getByRole("group", { name: "3D orbit" });
  const beforeOrbit = await orbit.screenshot();
  await drag(orbit, 60, 30);
  expect((await orbit.screenshot()).equals(beforeOrbit)).toBe(false);
  for (const axis of ["X", "Y", "Z"])
    await expect(page.getByLabel(`${axis} (m)`, { exact: true })).toHaveValue("0");
  await page.getByLabel("Main camera").selectOption("top");
  expect(desktopTop.height).toBeGreaterThan(desktopSide.height);
  await page
    .locator(".fit-page")
    .screenshot({ path: test.info().outputPath("desktop-alignment.png") });
  const wheelbase = page.getByRole("spinbutton", { name: "Wheelbase (m)", exact: true });
  const frontTrack = page.getByLabel("Front width (outside tires) (m)", { exact: true });
  const rearTrack = page.getByLabel("Rear width (outside tires) (m)", { exact: true });
  await wheelbase.fill("3.1");
  await wheelbase.press("ArrowUp");
  await expect(wheelbase).toHaveValue("3.11");
  await frontTrack.fill("1.62");
  await rearTrack.fill("1.58");
  const frontTire = page.getByLabel("Front tire width (m)", { exact: true });
  await frontTire.fill("0.82");
  expect(await frontTire.evaluate((input: HTMLInputElement) => input.validity.rangeOverflow)).toBe(true);
  await frontTire.fill("0.35");
  const frontRadius = page.getByLabel("Front wheel radius (m)", { exact: true });
  const rearRadius = page.getByLabel("Rear wheel radius (m)", { exact: true });
  await frontRadius.fill("0.38");
  await rearRadius.fill("0.41");
  await expect(page.getByText("Front outside width 1.620 m")).toBeVisible();
  const before = await Promise.all(views.map((v) => v.screenshot()));
  await drag(views[0]!, 30, 15);
  await expect(page.getByLabel("X (m)", { exact: true })).toHaveValue("0");
  await expect(page.getByLabel("Z (m)", { exact: true })).toHaveValue("0");
  await drag(views[0]!.getByTitle("Drag along X"), 20, 0);
  await expect(page.getByLabel("X (m)", { exact: true })).not.toHaveValue("0");
  await page.getByRole("button", { name: /Rotate E/ }).click();
  await drag(views[1]!, 22, 0);
  await expect(page.getByLabel("Z (°)", { exact: true })).not.toHaveValue("0");
  await page.getByRole("button", { name: /Scale R/ }).click();
  await drag(views[2]!, 20, 0);
  const scaleField = page.getByLabel("Scale (%)", { exact: true });
  expect(Number(await scaleField.inputValue())).toBeGreaterThan(100);
  await scaleField.fill("125");
  await page.getByRole("button", { name: "Scale +0.1%", exact: true }).click();
  await expect(scaleField).toHaveValue("125.1");
  await expect(wheelbase).toHaveValue("3.11");
  await expect(frontTrack).toHaveValue("1.62");
  await expect(rearTrack).toHaveValue("1.58");
  for (const [i, v] of views.entries())
    expect((await v.screenshot()).equals(before[i]!)).toBe(false);
  await page.setViewportSize({ width: 390, height: 844 });
  await views[0]!.scrollIntoViewIfNeeded();
  const top = (await views[0]!.boundingBox())!,
    side = (await views[1]!.boundingBox())!;
  expect(top.height).toBeGreaterThanOrEqual(200);
  await views[0]!
    .locator("..")
    .screenshot({ path: test.info().outputPath("mobile-alignment.png") });
  expect(side.y).toBeGreaterThanOrEqual(top.y + top.height);
  const cdp = await context.newCDPSession(page);
  await page.keyboard.press("w");
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const x = top.x + top.width / 2,
    y = top.y + top.height / 2;
  const z = await page.getByLabel("Z (m)", { exact: true }).inputValue();
  for (const [type, dy] of [
    ["touchStart", 0],
    ["touchMove", 25],
    ["touchEnd", 0],
  ] as const)
    await cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y: y + dy }],
    });
  await expect(page.getByLabel("Z (m)", { exact: true })).toHaveValue(z);
  await cdp.detach();
  await page.getByRole("button", { name: "Choose cars" }).click();
  const picker = combo("Choose cars");
  await picker.click();
  await picker.fill("No matching race car XYZ");
  await expect(page.getByRole("option")).toHaveCount(0);
  await picker.press("Escape");
  for (const [carName, game] of [
    [name, "Forza Motorsport"],
    [second, "Competizione"],
  ]) {
    await picker.click();
    await picker.fill(carName!);
    await page.getByRole("option").filter({ hasText: game! }).first().click();
  }
  const skipped = accCars.find((c) => c.name !== second)!;
  await expect(scaleField).toHaveValue("125.1");
  await page
    .getByRole("button", { name: "Apply to selected cars (2)", exact: true })
    .click();
  await row.getByText("Applied to (2)").click();
  await expect(row.getByText(name, { exact: false })).toBeVisible();
  await expect(row.getByText(second, { exact: false })).toBeVisible();
  await expect(row.getByText(skipped.name, { exact: false })).toHaveCount(0);
  for (const [prefix, lap] of [
    ["fm23", fm],
    ["acc", acc],
  ] as const) {
    await page.goto(
      "/" +
        prefix +
        "/sessions/" +
        lap.sessionId +
        "/replay/" +
        lap.id +
        "?forceWebGL=true",
      { waitUntil: "domcontentloaded" },
    );
    await expect(
      page.locator("[data-replay-scene] canvas[data-a-model-path]"),
    ).toHaveAttribute("data-a-model-path", /mcl39/i, { timeout: 60000 });
    await page.getByRole("button", { name: "Car model", exact: true }).click();
    await expect(combo("Car model")).toHaveValue(model);
    await expect(scaleField).toHaveValue("125.1");
    await expect(wheelbase).toHaveValue("3.11");
    await expect(frontTrack).toHaveValue("1.62");
    await expect(rearTrack).toHaveValue("1.58");
    await expect(frontTire).toHaveValue("0.35");
    await expect(frontRadius).toHaveValue("0.38");
    await expect(rearRadius).toHaveValue("0.41");
  }
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.goto(
    "/car-models/align?game=fm-2023&car=" + fm.carId + "&model=missing-model",
    { waitUntil: "domcontentloaded" },
  );
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(save).toBeDisabled();
});
