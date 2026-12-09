import { expect, test, type Page } from "@playwright/test";
import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join, normalize } from "node:path";

const f1Install = "/api/replay/game-installs/f1-2025";
const accInstall = "/api/replay/game-installs/acc";
const f1Venue = "/api/replay/f1-scene/venue?trackId=7";

test("Game settings detect installs, validate and persist a folder, and keep paths local", async ({ page, request, baseURL }, testInfo) => {
  const local = new URL(baseURL!);
  local.hostname = "127.0.0.1";
  const untrusted = new URL(local);
  untrusted.hostname = "localhost";
  const installation = new URL(f1Install, local);
  const start = await request.get(installation.href);
  expect(start.ok()).toBe(true);
  const initial = await start.json();
  const accStart = await request.get(new URL(accInstall, local).href);
  expect(accStart.ok()).toBe(true);
  const initialAcc = await accStart.json();
  const temporary = testInfo.outputPath("game folders");
  const candidate = join(temporary, "F1 25");
  const tracks = join(candidate, "2025_asset_groups", "environment_package", "tracks");
  const accFolder = join(temporary, "ACC");
  await mkdir(tracks, { recursive: true });
  await mkdir(accFolder);
  await writeFile(join(accFolder, "acc.exe"), "");
  const folder = await realpath(candidate);

  const openGames = async (target: Page, url: URL) => {
    await target.goto(url.href, { waitUntil: "domcontentloaded" });
    await target.getByRole("button", { name: "Settings" }).click();
    await target.getByRole("button", { name: "Games", exact: true }).click();
  };
  const f1 = page.getByRole("region", { name: "F1 2025", exact: true });
  const evo = page.getByRole("region", { name: /Assetto Corsa EVO/i });
  const acc = page.getByRole("region", { name: "Assetto Corsa Competizione", exact: true });
  const accInput = acc.getByRole("textbox", { name: /install folder/ });
  const input = f1.getByRole("textbox", { name: /install folder/ });
  const saveFolder = async (value: string, expectedStatus: number) => {
    await input.fill(value);
    const reply = page.waitForResponse(response => response.url() === installation.href && response.request().method() === "PUT");
    await f1.getByRole("button", { name: "Save", exact: true }).click();
    expect((await reply).status()).toBe(expectedStatus);
  };
  const setDirectory = (directory: string | null) => request.put(installation.href, { data: { directory }, headers: { Origin: local.origin } });

  try {
    await openGames(page, local);
    await expect(page.getByRole("heading", { name: "Game install locations" })).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: /install folder/ })).toHaveCount(7);
    await expect(page.getByRole("region", { name: "Automobilista 2", exact: true }).getByRole("textbox")).toBeVisible();
    const visibility = f1.getByRole("switch", { name: "F1 2025", exact: true });
    await expect(visibility).toBeVisible();
    const initiallyVisible = (await visibility.getAttribute("aria-checked")) === "true";
    const toggleVisibility = async (visible: boolean) => {
      const saved = page.waitForResponse(response => new URL(response.url()).pathname === "/api/settings" && response.request().method() === "PUT");
      await visibility.click();
      expect((await saved).ok()).toBe(true);
      await expect(visibility).toHaveAttribute("aria-checked", String(visible));
    };
    await toggleVisibility(!initiallyVisible);
    await toggleVisibility(initiallyVisible);
    if (process.env.AC_EVO_KSPKG) {
      await expect(evo.getByRole("status")).toHaveText("Found");
      await expect(evo.getByText("Automatic", { exact: true })).toBeVisible();
      await expect(evo.getByRole("textbox", { name: /install folder/ })).toHaveValue(normalize(dirname(process.env.AC_EVO_KSPKG)));
      await expect(evo.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
    } else {
      await expect(evo.getByRole("textbox")).toBeVisible();
    }
    if (!initial.detected) {
      await expect(f1.getByRole("status")).toHaveText("Not found");
      await expect(input).toBeEmpty();
      expect((await request.get(new URL(f1Venue, local).href)).status()).toBe(503);
    }

    await accInput.fill(accFolder);
    const accSaved = page.waitForResponse(response => new URL(response.url()).pathname === accInstall && response.request().method() === "PUT");
    await acc.getByRole("button", { name: "Save", exact: true }).click();
    expect((await accSaved).ok()).toBe(true);
    await expect(acc.getByRole("status")).toHaveText("Found");

    await saveFolder("relative folder", 400);
    await expect(f1.getByRole("alert")).toContainText("missing the expected game assets");
    await saveFolder(temporary, 400);
    expect(await (await request.get(installation.href)).json()).toEqual(initial);

    await saveFolder(candidate, 200);
    await expect(f1.getByRole("status")).toHaveText("Found");
    await expect(f1.getByText("Manual", { exact: true })).toBeVisible();
    await expect(input).toHaveValue(folder);
    const venue = await request.get(new URL(f1Venue, local).href);
    expect(venue.status()).toBe(404);
    expect(await venue.json()).toEqual({ error: "F1 track layout not installed" });
    await openGames(page, local);
    await expect(input).toHaveValue(folder);
    await expect(accInput).toHaveValue(await realpath(accFolder));
    await expect(acc.getByText("Manual", { exact: true })).toBeVisible();

    const remoteRead = await request.get(new URL(f1Install, untrusted).href);
    expect(remoteRead.status()).toBe(403);
    expect(await remoteRead.text()).not.toContain(folder);
    const remoteWrite = await request.put(new URL(f1Install, untrusted).href, { data: { directory: null }, headers: { Origin: untrusted.origin } });
    expect(remoteWrite.status()).toBe(403);
    const remotePage = await page.context().newPage();
    await openGames(remotePage, untrusted);
    await expect(remotePage.getByText("Install locations are available only on the local RaceIQ dashboard.").first()).toBeVisible();
    await expect(remotePage.getByRole("textbox", { name: /install folder/ })).toHaveCount(0);
    await remotePage.close();

    await rm(tracks, { recursive: true });
    await openGames(page, local);
    await expect(f1.getByRole("status")).toHaveText("Not found");
    await expect(f1.getByText("Manual", { exact: true })).toBeVisible();
    await expect(input).toHaveValue(folder);
    await expect(input).toBeEnabled();
    const clear = page.waitForResponse(response => response.url() === installation.href && response.request().method() === "PUT");
    await f1.getByRole("button", { name: "Use automatic detection" }).click();
    expect((await clear).ok()).toBe(true);
    await expect(f1.getByRole("status")).toHaveText(initial.detected ? "Found" : "Not found");
    await expect(input).toHaveValue(initial.source === "automatic" ? initial.directory : "");
  } finally {
    const restored = await setDirectory(initial.source === "manual" && initial.detected ? initial.directory : null);
    expect(restored.ok()).toBe(true);
    const accRestored = await request.put(new URL(accInstall, local).href, {
      data: { directory: initialAcc.source === "manual" && initialAcc.detected ? initialAcc.directory : null },
      headers: { Origin: local.origin },
    });
    expect(accRestored.ok()).toBe(true);
    await rm(temporary, { recursive: true, force: true });
  }
});
