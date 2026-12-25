import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { CornerAction } from "@raceiq/lap-replay-contracts";
import { compareQuery, getDistinctPair } from "@raceiq/e2e-support/compare/interaction-helpers";

test.describe.configure({ mode: "serial" });

type TrackSegment = {
  type: string;
  name: string;
  number?: number;
  startFrac: number;
  endFrac: number;
};

async function configureMockAi(request: APIRequestContext): Promise<Record<string, unknown>> {
  const originalResponse = await request.get("/api/settings");
  expect(originalResponse.ok()).toBe(true);
  const original = await originalResponse.json() as Record<string, unknown>;
  const response = await request.put("/api/settings", {
    data: {
      aiProvider: "openai-compatible",
      aiModel: "mock-corner-actions",
      chatProvider: "openai-compatible",
      chatModel: "mock-corner-actions",
      localEndpoint: "http://127.0.0.1:9/v1",
    },
  });
  expect(response.ok()).toBe(true);
  return original;
}

async function cornerSegments(request: APIRequestContext, trackId: string): Promise<TrackSegment[]> {
  const response = await request.get(`/api/track-sectors/${encodeURIComponent(trackId)}?gameId=fm-2023`);
  expect(response.ok()).toBe(true);
  const payload = await response.json() as { segments?: TrackSegment[] };
  return (payload.segments ?? []).filter((segment) => segment.type === "corner" && typeof segment.number === "number" && segment.endFrac > segment.startFrac);
}

function label(segment: TrackSegment): string {
  return `T${segment.number}`;
}

function action(segment: TrackSegment, id: string, path: string, text: string, target: CornerAction["target"]): CornerAction {
  const start = text.indexOf(label(segment));
  return {
    id,
    cornerKey: `t${segment.number}`,
    label: segment.name && segment.name !== label(segment) ? `${label(segment)} (${segment.name})` : label(segment),
    target,
    path,
    span: { start, end: start + label(segment).length },
  };
}

function inputsFixture(segment: TrackSegment) {
  const corner = label(segment);
  const verdict = `Brake later into ${corner} on lap A.`;
  const fix = `Release the brake earlier at ${corner}.`;
  const lapB = `Lap B is already smooth at ${corner}.`;
  return {
    verdict,
    segments: [{ name: corner, type: "corner", throttle: "Roll on earlier.", brake: "Brake 8 m later.", steering: "One clean arc.", action: fix, severity: "moderate" }],
    coaching: [{ tip: "Match lap B", detail: lapB, targetLap: "B" }],
    actions: [
      action(segment, "a-verdict-A", "verdict", verdict, "A"),
      action(segment, "a-fix-linked", "segments[0].action", fix, "linked"),
      action(segment, "a-detail-B", "coaching[0].detail", lapB, "B"),
    ],
  };
}

async function mock(page: Page, lapAId: number, lapBId: number, fixtureBody: unknown) {
  const base = `**/api/laps/${lapAId}/compare/${lapBId}`;
  await page.route(`${base}/inputs-analyse**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith("/status")) return route.fulfill({ json: { status: "none" } });
    if (request.method() === "POST" && url.searchParams.get("cacheOnly") === "true") {
      return route.fulfill({ json: { analysis: JSON.stringify(fixtureBody), cached: true } });
    }
    return route.continue();
  });
  await page.route(`${base}/chat**`, async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { messages: [] } });
    return route.continue();
  });
}

/** The background classification notice is a dialog too. */
const inputsDialog = (page: Page) => page.getByRole("dialog").filter({ has: page.locator("[data-corner-action]") });

async function openInputsView(page: Page): Promise<void> {
  const toggle = page.locator('[data-panel-toggle="spectate-ai-panel"]');
  if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
  const view = page.locator("#spectate-ai-panel").getByRole("button").filter({ hasText: "View" }).first();
  await expect(view).toBeVisible({ timeout: 30_000 });
  await view.click();
  await expect(inputsDialog(page)).toBeVisible();
}

test("compare linked A/B focus highlights both bounds and targets each lap", async ({ page, request }) => {
  test.setTimeout(220_000);
  const original = await configureMockAi(request);
  const pair = await getDistinctPair(request, "fm-2023");
  const segments = await cornerSegments(request, pair.lapA.trackId);
  const corner = segments[0]!;
  try {
    await mock(page, pair.lapA.id, pair.lapB.id, inputsFixture(corner));
    await page.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate&ai=1`);
    await expect(page.locator("[data-spectate-workspace]")).toBeVisible();
    const telemetryToggle = page.locator('[data-panel-toggle="spectate-telemetry-panel"]');
    if (await telemetryToggle.getAttribute("aria-expanded") !== "true") await telemetryToggle.click();
    await expect(page.locator("#spectate-telemetry-panel")).toBeVisible();

    await openInputsView(page);
    let dialog = inputsDialog(page);
    await dialog.locator('[data-corner-action="a-verdict-A"]').click();
    await expect(page.locator("[data-corner-focus-active='true']")).toBeVisible();
    await expect(page.locator('[data-corner-focus-side="a"]').first()).toHaveAttribute("data-corner-focus-start", String(corner.startFrac));
    await expect(page.locator('[data-corner-focus-side="b"]')).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-corner-focus-active='true']")).toHaveCount(0);

    await openInputsView(page);
    dialog = inputsDialog(page);
    // The bands exist only while the corner replays, so start watching before the click.
    const bands = page.waitForFunction(() => {
      const { cornerFocusing, cornerBandsA, cornerBandsB } = document.querySelector<HTMLElement>("#spectate-telemetry-panel [data-corner-focusing]")?.dataset ?? {};
      return cornerFocusing === "true" && cornerBandsA && cornerBandsB ? { a: cornerBandsA, b: cornerBandsB } : null;
    });
    await dialog.locator('[data-corner-action="a-fix-linked"]').click();
    const { a, b } = (await (await bands).jsonValue())!;
    expect(a).not.toBe(b);
    await expect(page.locator('[data-corner-focus-active="true"]')).toBeVisible();
    await expect(page.locator('[data-corner-focus-side="a"]')).toHaveCount(1);
    await expect(page.locator('[data-corner-focus-side="b"]')).toHaveCount(1);
    await dialog.getByRole("button", { name: "Close" }).click();
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-corner-focus-active='true']")).toHaveCount(0);

    await openInputsView(page);
    dialog = inputsDialog(page);
    await dialog.locator('[data-corner-action="a-detail-B"]').focus();
    await page.keyboard.press("Enter");
    await expect(page.locator('[data-corner-focus-side="b"]').first()).toHaveAttribute("data-corner-focus-start", String(corner.startFrac));
    await expect(page.locator('[data-corner-focus-side="a"]')).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close" }).click();
    await page.keyboard.press("Escape");
  } finally {
    await request.put("/api/settings", { data: original });
  }
});
