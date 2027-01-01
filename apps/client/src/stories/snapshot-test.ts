import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";

const historicalDashboardNames: Record<string, string> = {
  "/api/car-name/42": "F1 2025",
  "/api/car-name/1742": "BMW M4",
  "/api/car-name/1001": "GT3",
  "/api/car-name/lamborghini_huracan_gt3_evo2": "Lamborghini Huracan GT3 EVO2",
  "/api/track-name/101": "Watkins Glen International",
  "/api/track-name/%5B%22Spa%22%2C%22%22%5D": "Spa-Francorchamps",
};

// Closed loop through the F1 story fixture's car position (-135.6, -815.1) so the overlay track map draws on track.
const overlayTrackOutline = Array.from({ length: 96 }, (_, index) => {
  const angle = (index / 96) * Math.PI * 2;
  return { x: Math.round((-256.1 + Math.cos(angle) * 185) * 10) / 10, z: Math.round((-955.3 + Math.sin(angle) * 185) * 10) / 10 };
});

const jsonGetFixtures: Record<string, unknown> = {
  "/api/settings": DEFAULT_DISPLAY_SETTINGS,
  "/api/car-model-configs": {},
  "/api/resolve-names": { trackNames: { "7": "Spa-Francorchamps", "12": "Nürburgring" }, carNames: { "42": "Huracan GT3", "43": "BMW M4 GT3" } },
  "/api/laps/10/semantic-telemetry": {},
  "/api/cars": [],
  "/api/acc/cars/42/class": { class: "GT3" },
  "/api/acc/cars": [{ model: "huracan_gt3_evo2", name: "Huracan GT3" }],
  "/api/overlays/host": { state: "running", editing: true },
  "/api/overlays/presets": { presets: [] },
  "/api/live/screen-standings/status": { state: "unsupported", gameId: null, latest: null },
  "/api/sessions": [],
  "/api/sessions/4/recap": null,
  "/api/race-plans/active": { plans: [] },
  "/api/experiments/run": { run: null },
  "/api/experiments/42/setup-candidates": { candidates: [] },
  "/api/experiments/43/setup-candidates": { candidates: [] },
  "/api/tunes": [],
  "/api/track-outline/7": { points: overlayTrackOutline, closed: true, recorded: true },
  "/api/track-outline/12": { points: overlayTrackOutline, closed: true, recorded: true },
  "/api/track-outline/101": { points: overlayTrackOutline, closed: true, recorded: true },
  "/api/track-outline/%5B%22Spa%22%2C%22%22%5D": { points: overlayTrackOutline, closed: true, recorded: true },
  "/api/track-boundaries/7": null,
  "/api/track-boundaries/101": null,
  "/api/track-boundaries/%5B%22Spa%22%2C%22%22%5D": null,
  "/api/track-sector-boundaries/7": null,
};

const textGetFixtures: Record<string, string> = {
  "/api/track-name/7": "Spa-Francorchamps",
  "/api/car-name/301": "Huracan GT3",
  "/api/car-name/42": "F1 2025",
};

const tuneChatPath = /^\/api\/(?:chats\/tune-session-(?:42|43)\/(?:generations|run)|experiments\/(?:42|43)\/chat)$/;

function tuneChatFixture(path: string): unknown {
  const sessionId = path.match(/(?:tune-session-|experiments\/)(42|43)/)?.[1];
  const threadId = `tune-session-${sessionId}`;
  if (path.endsWith("/generations")) return { activeThreadId: threadId, generations: [{ threadId, generation: 1, active: true }] };
  return path.endsWith("/chat") ? { messages: [] } : { status: "none" };
}

interface FixtureResponse { status: number; contentType: string; body: string }

const json = (body: unknown, status = 200): FixtureResponse => ({ status, contentType: "application/json", body: JSON.stringify(body) });
const text = (body: string): FixtureResponse => ({ status: 200, contentType: "text/plain", body });

const getFixtureResolvers: ReadonlyArray<(path: string) => FixtureResponse | null> = [
  (path) => process.env.RACEIQ_UI_DIFF_CAPTURE === "1" && historicalDashboardNames[path] ? text(historicalDashboardNames[path]) : null,
  (path) => Object.hasOwn(jsonGetFixtures, path) ? json(jsonGetFixtures[path]) : null,
  (path) => Object.hasOwn(textGetFixtures, path) ? text(textGetFixtures[path]) : null,
  (path) => tuneChatPath.test(path) ? json(tuneChatFixture(path)) : null,
];

function getFixtureResponse(path: string): FixtureResponse | null {
  for (const resolve of getFixtureResolvers) {
    const response = resolve(path);
    if (response) return response;
  }
  return null;
}

function fixtureResponse(method: string, path: string): FixtureResponse | null {
  if (method === "GET") return getFixtureResponse(path);
  return method === "POST" && path === "/api/laps/aligned-telemetry" ? json({ error: "offline fixture" }, 500) : null;
}

const test = base.extend<{ isolatedApi: void }>({
  isolatedApi: [
    async ({ page }, use) => {
      const unexpected: string[] = [];
      await page.route("**/api/**", async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        const response = fixtureResponse(request.method(), path);
        if (!response) {
          unexpected.push(`${request.method()} ${path}`);
          await route.abort();
          return;
        }
        await route.fulfill(response);
      });
      await use();
      expect(unexpected, "Storybook snapshot requests must use explicit offline fixtures").toEqual([]);
    },
    { auto: true },
  ],
});

// Seed only absent baselines: Playwright's default "missing" mode writes them
// but still fails the test. Always run the screenshot assertion afterwards so
// capture failures, unstable rendering, and existing image differences still fail.
async function expectScreenshot(target: Page | Locator, name: string, options: { fullPage?: boolean; animations?: "disabled" | "allow"; timeout?: number } = {}) {
  const info = test.info();
  const baseline = info.snapshotPath(name, { kind: "screenshot" });
  if (info.config.updateSnapshots === "missing" && !existsSync(baseline)) {
    const screenshot = await target.screenshot({ animations: "disabled", caret: "hide", scale: "css", ...options });
    mkdirSync(dirname(baseline), { recursive: true });
    try {
      writeFileSync(baseline, screenshot, { flag: "wx" });
    } catch (error) {
      // Another worker may have initialized it while we captured the page.
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  await expect(target).toHaveScreenshot(name, options);
}

export { expect, expectScreenshot, test };
