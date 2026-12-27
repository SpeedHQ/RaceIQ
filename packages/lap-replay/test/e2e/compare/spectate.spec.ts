import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { getTelemetryVariable, isTelemetryVariableId } from "@raceiq/shared/telemetry/catalog/query";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors"
import { SEEDED_GAME_CASES } from "@raceiq/e2e-support/support/seeded/cases"
import { getSeededLaps } from "@raceiq/e2e-support/compare/helpers"
import { compareQuery, getDistinctPair } from "@raceiq/e2e-support/compare/interaction-helpers"
import { KNOWN_PRESETS, resetPanelLayouts } from "@raceiq/e2e-support/support/panel-layouts";
import { MOTION_REPLAY_MEDIA_TYPE } from "@raceiq/lap-replay-contracts";

test.beforeEach(({ request }) => resetPanelLayouts(request));
test.afterEach(({ request }) => resetPanelLayouts(request));

const TELEMETRY = "spectate-telemetry-panel";
const dockPage = (page: Page, index: number) => page.locator(`[data-dock-pages] [data-dock-page="${index}"]`);

async function animationFrames(page: Page, count: number) {
  await page.evaluate(
    (total) =>
      new Promise<void>((resolve) => {
        let remaining = total;
        const next = () => {
          if (--remaining <= 0) resolve();
          else requestAnimationFrame(next);
        };
        requestAnimationFrame(next);
      }),
    count,
  );
}
const requiredGames = ["fm-2023", "acc"] as const;
for (const gameId of requiredGames) {
  const game = SEEDED_GAME_CASES.find((candidate) => candidate.gameId === gameId && candidate.supportedFeatures.includes("compare"));
  if (!game) throw new Error(`Spectate acceptance prerequisite missing: seeded compare case for ${gameId}`);

  test(`${game.name} Spectate uses recorded replay and keeps controls/layout coherent`, async ({ page, request }, testInfo) => {
    test.setTimeout(70_000);
    const browserErrors = collectBrowserErrors(page);
    const [laps, pair] = await Promise.all([getSeededLaps(request, game.gameId), getDistinctPair(request, game.gameId)]);
    const seeded = await request.put("/api/settings/panel-layouts/spectate-panel-width", {
      data: {
        widths: {}, railWidth: null, docked: [TELEMETRY], order: [TELEMETRY], knownPresets: KNOWN_PRESETS, activePage: 0,
        pages: [{ name: "Empty", docked: [], widths: {}, railWidth: null }],
      },
    });
    expect(seeded.ok()).toBe(true);
    const fullLapRequests: string[] = [], partRequests: string[] = [];
    page.on("request", (sent) => {
      const [, lapId, resource] = /\/api\/laps\/(\d+)\/(semantic-telemetry|replay-parts\/\d+)$/.exec(new URL(sent.url()).pathname) ?? [];
      if (!resource || ![pair.lapA.id, pair.lapB.id].includes(Number(lapId))) return;
      if (resource !== "semantic-telemetry") partRequests.push(lapId!);
      else if (sent.headers().accept !== MOTION_REPLAY_MEDIA_TYPE) fullLapRequests.push(sent.url());
    });
    const [replays] = await Promise.all([
      Promise.all([pair.lapA, pair.lapB].map(async (lap) => {
        const found = laps.find((candidate) => candidate.id === lap.id);
        if (!found) throw new Error(`${game.gameId} seeded lap ${lap.id} disappeared from live API`);
        const replay = await request.get(`/api/laps/${lap.id}/semantic-telemetry`, { headers: { "X-Game-Id": game.gameId } });
        expect(replay.ok(), `${game.gameId} recorded semantic replay for lap ${lap.id}`).toBe(true);
        const recorded = (await replay.json()) as { requestedSemanticIds: string[]; envelopes: Array<{ values: Array<{ semanticId: string; value: unknown; state?: string; freshness?: string }> }> };
        expect(recorded.envelopes.length, `${game.gameId} native replay envelopes for lap ${lap.id}`).toBeGreaterThan(2);
        return recorded;
      })),
      page.goto(`/${game.prefix}/compare?${compareQuery(pair)}&view=spectate`, { waitUntil: "domcontentloaded" }),
    ]);
    await expect(page.locator("#compare-tab-spectate")).toHaveAttribute("aria-selected", "true");
    const body = page.locator("[data-spectate-view]");
    await expect(body).toBeVisible();
    const replayClock = page.locator("[data-spectate-playback]");
    await expect(replayClock).toHaveAttribute("data-duration", /[1-9]/);
    await expect.poll(async () => page.locator("[data-spectate-scene]").getAttribute("data-scene-ready")).toBe("true");
    await expect(page.locator('canvas[data-renderer-backend="webgpu"], canvas[data-renderer-backend="webgl2"]')).toBeVisible();
    await expect(page.getByRole("region", { name: "Driver input comparison" })).toBeVisible();
    expect(Number(await replayClock.getAttribute("data-time")), "aligned cursor deep link enters at its physical location").toBeGreaterThan(0);
    await page.getByRole("slider", { name: "Replay position" }).press("Home");
    await expect.poll(async () => Number(await replayClock.getAttribute("data-time"))).toBe(0);
    await animationFrames(page, 3);

    const renderedCanvas = page.locator("[data-spectate-scene] canvas").first();
    if (game.gameId === "fm-2023") await expect.poll(async () => Number(await renderedCanvas.getAttribute("data-track-edge-count"))).toBeGreaterThan(0);
    for (const side of ["a", "b"]) {
      await expect.poll(async () => Number(await renderedCanvas.getAttribute(`data-${side}-racing-line-segments`))).toBeGreaterThan(0);
      await expect.poll(async () => Number(await renderedCanvas.getAttribute(`data-${side}-brake-segments`))).toBeGreaterThan(0);
      await expect.poll(async () => Number(await renderedCanvas.getAttribute(`data-${side}-throttle-segments`))).toBeGreaterThan(0);
    }
    // Input walls split pedals into their own lifted lines; switching them off restores the single input-coloured line.
    const inputWalls = page.getByRole("switch", { name: "Pedal input walls" });
    await expect(inputWalls).toHaveAttribute("aria-checked", "true");
    await expect(renderedCanvas).toHaveAttribute("data-input-walls", "true");
    for (const side of ["a", "b"]) await expect.poll(async () => Number(await renderedCanvas.getAttribute(`data-${side}-pedal-line-runs`))).toBeGreaterThan(0);
    await inputWalls.click();
    await expect(renderedCanvas).toHaveAttribute("data-input-walls", "false");
    for (const side of ["a", "b"]) await expect(renderedCanvas).toHaveAttribute(`data-${side}-pedal-line-runs`, "0");
    await inputWalls.click();
    await expect(renderedCanvas).toHaveAttribute("data-input-walls", "true");
    for (const [index, side] of ["a", "b"].entries()) {
      const initialFrame = replays[index]!.envelopes[0]!;
      for (const [field, semanticId] of [
        ["x", "motion.position-x"],
        ["z", "motion.position-z"],
        ["yaw", "motion.yaw"],
      ] as const) {
        const expected = initialFrame.values.find(
          (entry) => entry.semanticId === semanticId && (entry.state == null || entry.state === "ok") && (entry.freshness == null || entry.freshness === "fresh"),
        )?.value;
        expect(typeof expected, `${game.gameId} fixture ${side} has recorded ${semanticId}`).toBe("number");
        const rendered = await renderedCanvas.getAttribute(`data-${side}-${field}`);
        expect(rendered).not.toBe("");
        expect(Number(rendered), `${side} rendered ${field} matches native recording`).toBeCloseTo(Number(expected), 2);
      }
    }
    // Replay clocks and distance registration drive playback rather than telemetry charts.
    const playbackChannels: Record<string, true | undefined> = {
      "timing.current-lap": true,
      "timing.current-race-time": true,
      "timing.distance-traveled": true,
      "timing.lap-fraction": true,
    };
    const recordedChannels = new Set(replays.flatMap((replay) => replay.envelopes.flatMap((frame) => frame.values
      .filter((entry) => (entry.state == null || entry.state === "ok") && (entry.freshness == null || entry.freshness === "fresh")
        && (typeof entry.value === "number" && Number.isFinite(entry.value) || Array.isArray(entry.value) && entry.value.some((value) => typeof value === "number" && Number.isFinite(value))))
      .map((entry) => entry.semanticId))));
    const expectedChannels = new Set(replays.flatMap((replay) => replay.requestedSemanticIds).filter((id) => recordedChannels.has(id) && !playbackChannels[id] && isTelemetryVariableId(id) && getTelemetryVariable(id).valueType === "number"));
    const categoryTabs = page.locator('[id^="spectate-category-"]');
    const telemetryPanel = page.locator("#spectate-telemetry-panel");
    const timeDelta = telemetryPanel.locator('[data-channel-id="comparison.time-delta"]');
    const tiresTab = telemetryPanel.locator("#spectate-category-tires");
    // The panel first renders a partial category list and fills it in once both recorded replays arrive.
    await expect(tiresTab).toBeVisible({ timeout: 30_000 });
    const actualChannels = new Set<string>();
    for (const tab of await categoryTabs.all()) {
      await tab.click();
      await expect(timeDelta).toHaveCount(1);
      await expect(timeDelta).toBeVisible();
      for (const id of await page.locator("[data-channel-id]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-channel-id")))) {
        if (id) actualChannels.add(id);
      }
    }
    for (const id of expectedChannels) expect(actualChannels.has(id), `${game.gameId} replay-visible channel ${id}`).toBe(true);
    await tiresTab.click();
    const deltaTop = (await timeDelta.boundingBox())!.y;
    await timeDelta.hover();
    await page.mouse.wheel(0, 400);
    await expect.poll(() => telemetryPanel.locator("[data-spectate-scroll]").evaluate((element) => element.scrollTop)).toBeGreaterThan(100);
    expect(Math.abs((await timeDelta.boundingBox())!.y - deltaTop)).toBeLessThan(2);
    await expect(timeDelta.locator("canvas")).toHaveAttribute("data-current-a", /^-?\d/);
    const initialTime = Number(await replayClock.getAttribute("data-time"));
    const initialLock = await replayClock.getAttribute("data-position-lock");
    expect(initialLock).toBe("true");
    const lock = page.getByRole("switch", { name: "Lock cars to same track position" });
    await lock.click();
    await expect(replayClock).toHaveAttribute("data-position-lock", "false");
    expect(Number(await replayClock.getAttribute("data-time"))).toBe(initialTime);
    await lock.click();
    await expect(replayClock).toHaveAttribute("data-position-lock", "true");
    expect(Number(await replayClock.getAttribute("data-time"))).toBe(initialTime);

    const seek = page.getByRole("slider", { name: "Replay position" });
    await seek.focus();
    await seek.press("Home");
    await expect.poll(async () => Number(await replayClock.getAttribute("data-time"))).toBeCloseTo(0, 3);
    await seek.press("End");
    await expect.poll(async () => Number(await replayClock.getAttribute("data-time"))).toBeGreaterThan(initialTime);
    await lock.click();
    await expect(replayClock).toHaveAttribute("data-position-lock", "false");
    expect(Number(await replayClock.getAttribute("data-time"))).toBeGreaterThan(initialTime);
    await seek.press("Home");
    const sliderBounds = await seek.boundingBox();
    if (!sliderBounds) throw new Error("Replay slider has no layout");
    await seek.click({ position: { x: sliderBounds.width / 2, y: sliderBounds.height / 2 } });
    await expect.poll(async () => Math.abs(Number(await replayClock.getAttribute("data-a-time")) - Number(await replayClock.getAttribute("data-b-time")))).toBeLessThan(0.02);
    await lock.click();
    await expect(replayClock).toHaveAttribute("data-position-lock", "true");
    await page.getByRole("button", { name: "Play replay" }).click();
    await expect(replayClock).toHaveAttribute("data-playing", "true");
    const beforePlayback = Number(await replayClock.getAttribute("data-time"));
    await expect.poll(async () => Number(await replayClock.getAttribute("data-time"))).toBeGreaterThan(beforePlayback + 0.05);
    await page.getByRole("button", { name: "Pause replay" }).click();
    await expect(replayClock).toHaveAttribute("data-playing", "false");
    const pausedAt = Number(await replayClock.getAttribute("data-time"));
    await animationFrames(page, 30);
    expect(Number(await replayClock.getAttribute("data-time"))).toBe(pausedAt);

    await page.getByRole("tab", { name: "Focus View", exact: true }).click();
    await expect(page.getByRole("tab", { name: "Focus View", exact: true })).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: "Spectate" }).click();
    await expect(replayClock).toBeVisible();
    await expect(replayClock).toHaveAttribute("data-playing", "false");
    const roundTripTime = Number(await replayClock.getAttribute("data-time"));
    await page.goBack();
    await expect(page.getByRole("tab", { name: "Focus View", exact: true })).toHaveAttribute("aria-selected", "true");
    await page.goForward();
    await expect(page.getByRole("tab", { name: "Spectate" })).toHaveAttribute("aria-selected", "true");
    await expect.poll(async () => Number(await replayClock.getAttribute("data-time"))).toBeCloseTo(roundTripTime, 2);

    const reduceMotion = await page.emulateMedia({ reducedMotion: "reduce" });
    void reduceMotion;
    const overview = page.getByRole("group", { name: "Circuit segment map" });
    await expect(overview).toBeVisible();
    const segmentButtons = overview.getByRole("button");
    expect(await segmentButtons.count(), "authoritative seeded segment actions").toBeGreaterThan(0);
    await segmentButtons.last().focus();
    await segmentButtons.last().press("Enter");
    const segmentTime = Number(await replayClock.getAttribute("data-time"));
    expect(segmentTime).not.toBe(roundTripTime);
    await expect(replayClock).toHaveAttribute("data-playing", "false");
    await page.emulateMedia({ reducedMotion: "no-preference" });

    const separator = page.getByRole("separator", { name: "Resize panels", exact: true });
    const widthBefore = Number(await body.getAttribute("data-panel-width"));
    await separator.focus();
    await separator.press("ArrowLeft");
    await expect.poll(async () => Number(await body.getAttribute("data-panel-width"))).toBeGreaterThan(widthBefore);
    const resized = await body.getAttribute("data-panel-width");
    await dockPage(page, 1).click();
    await expect(body).toHaveAttribute("data-panel-collapsed", "true");
    await expect(page.getByRole("group", { name: "Circuit segment map" })).toBeVisible();
    await dockPage(page, 0).click();
    await expect(body).toHaveAttribute("data-panel-collapsed", "false");
    await expect(body).toHaveAttribute("data-panel-width", resized!);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(body).toBeVisible();
    await expect(body).toHaveAttribute("data-panel-width", resized!);
    const axes = page.locator("[data-channel-id]");
    expect(await axes.count()).toBeGreaterThan(0);
    expect(await axes.evaluateAll((rows) => rows.every((row) => row.getAttribute("data-axis-start") === "-10" && row.getAttribute("data-axis-end") === "10"))).toBe(true);
    const render = body.locator("main");
    const panel = page.getByRole("complementary", { name: "Telemetry", exact: true });
    const renderBox = await render.boundingBox(),
      panelBox = await panel.boundingBox(),
      playbackBox = await replayClock.boundingBox();
    if (!renderBox || !panelBox || !playbackBox) throw new Error("Spectate layout is not measurable");
    expect(Math.abs(playbackBox.x + playbackBox.width - panelBox.x)).toBeLessThan(2);
    expect(Math.abs(panelBox.y + panelBox.height - (playbackBox.y + playbackBox.height))).toBeLessThan(2);
    const sceneCanvas = page.locator("[data-spectate-scene] canvas").first();
    // After a reload, models and textures finish loading and redraw the scene; a paused scene must still settle and stay settled.
    await expect.poll(async () => {
      const before = await sceneCanvas.getAttribute("data-render-count");
      await animationFrames(page, 30);
      return (await sceneCanvas.getAttribute("data-render-count")) === before;
    }, { message: "paused scene stops drawing", timeout: 30_000 }).toBe(true);
    await expect(page.getByRole("tab", { name: "Spectate" })).toHaveAttribute("aria-selected", "true");
    await expect(page).toHaveURL(new RegExp(`lapA=${pair.lapA.id}.*lapB=${pair.lapB.id}`));

    await page.screenshot({ path: testInfo.outputPath(`${game.gameId}-spectate-desktop.png`), fullPage: true, animations: "disabled" });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(body).toHaveAttribute("data-panel-collapsed", "false");
    await expect(page.locator("#spectate-telemetry-panel")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`${game.gameId}-spectate-narrow.png`), fullPage: true, animations: "disabled" });

    await expect.poll(() => new Set(partRequests).size, "both laps load their details in parts").toBe(2);
    expect(fullLapRequests, "whole laps are only read for motion").toEqual([]);
    expect(browserErrors.errors).toEqual([]);

    await page.route("**/api/laps/*/semantic-telemetry", (route) => route.abort("failed").catch(() => undefined));
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByRole("alert")).toBeVisible();
  });
}
