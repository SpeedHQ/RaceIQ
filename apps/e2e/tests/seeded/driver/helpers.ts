import { type APIRequestContext, expect, type Locator, type Page } from "@playwright/test";
import type { DriverProfileOverview, DriverTrait, DriverTraitId } from "@raceiq/shared/racing/driver-profile/overview";

export const TRAIT_NAMES: Record<DriverTraitId, string> = {
  braking: "Braking",
  "trail-braking": "Trail braking",
  throttle: "Throttle application",
  consistency: "Consistency",
  "tyre-management": "Tyre management",
  racecraft: "Racecraft",
};

const REASONS = {
  "not-enough-evidence": "not enough evidence",
  "not-analysed": "laps not analysed yet",
  "unsupported-by-game": "not supported by this game",
};

export function traitText(trait: DriverTrait): string {
  const name = TRAIT_NAMES[trait.id];
  if (trait.current.score === null) return `${name}: not measured, ${REASONS[trait.unavailableReason!]}`;
  const change = trait.delta === null ? "New" : trait.delta === 0 ? "no change" : `${trait.delta > 0 ? "up" : "down"} ${Math.abs(trait.delta)}`;
  return `${name}: ${trait.current.score}, ${change}`;
}

export async function fetchOverview(request: APIRequestContext, gameId: string): Promise<DriverProfileOverview> {
  const response = await request.get("/api/drivers/profile/overview", { headers: { "X-Game-Id": gameId } });
  expect(response.ok()).toBe(true);
  return (await response.json()) as DriverProfileOverview;
}

export async function settledOverview(request: APIRequestContext, gameId: string): Promise<DriverProfileOverview> {
  await expect.poll(async () => (await fetchOverview(request, gameId)).career.pendingSessions, { timeout: 30_000 }).toBe(0);
  return fetchOverview(request, gameId);
}

export function card(page: Page, heading: string): Locator {
  return page.locator("section").filter({ has: page.getByRole("heading", { name: heading, exact: true }) });
}

export async function expectTraits(page: Page, overview: DriverProfileOverview): Promise<void> {
  const items = card(page, "Style fingerprint").locator("ul").first().getByRole("listitem");
  await expect(items).toHaveText(overview.traits.map(traitText));
}
