import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { runtime } from "@raceiq/e2e-support/config/runtime";
import { SEEDED_GAME_CASES, type SeededGame } from "@raceiq/e2e-support/support/seeded/cases";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryGameLink } from "@raceiq/shared/telemetry/catalog/contracts";
import { TELEMETRY_CATALOG } from "@raceiq/shared/telemetry/catalog/data";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

const RECORDING_BY_GAME: Record<SeededGame["gameId"], string> = {
  "fm-2023": "fm-2023-2026-04-09T21-55-03-186Z",
  "f1-2025": "f1-2025-2026-04-22T11-42-43-029Z",
  acc: "acc-2026-04-23T16-42-16-158Z",
  "ac-evo": "session-ac-evo-mid-2026-04-21T20-24-34-810Z",
  iracing: "iracing-daytona-am-vantage-gt3-pit",
};
const CATEGORY_BY_FRESHNESS = { continuous: "dynamic", static: "static", "session-update": "event", "pit-snapshot": "event" } as const;
type CatalogField = { readonly field: keyof TelemetryPacket; readonly expectedCategory?: "dynamic" | "static" | "event" | "unsupported" };
const CATALOG_FIELDS: readonly CatalogField[] = [
  { field: "Speed", expectedCategory: "dynamic" },
  { field: "CurrentLap", expectedCategory: "dynamic" },
  { field: "DrsActive" },
  { field: "HandBrake" },
  { field: "NumCylinders" },
  { field: "TireTempFL" },
];
function categoryForLink(link: TelemetryGameLink): "dynamic" | "static" | "event" | "unsupported" {
  return link.kind === "unavailable" ? "unsupported" : CATEGORY_BY_FRESHNESS[link.freshness];
}
function catalogForField(gameId: GameId, field: keyof TelemetryPacket) {
  const variable = TELEMETRY_CATALOG.variables.find((candidate) => candidate.packetFields?.includes(field));
  expect(variable, `${gameId} ${field} must exist in authoritative telemetry catalog`).toBeDefined();
  return { variable: variable!, link: variable!.games[gameId] };
}
function fieldRow(page: Page, field: string) {
  return page.locator(`[data-telemetry-field="${field}"]`);
}
async function replayRawRecording(page: Page, request: APIRequestContext, game: SeededGame): Promise<void> {
  await expect(page.getByTestId(game.gameId === "ac-evo" ? "dev-telemetry-page" : "raw-telemetry-page")).toHaveAttribute(
    game.gameId === "ac-evo" ? "data-subscribed" : "data-subscribed",
    "true",
    { timeout: 20_000 },
  );
  const replayResponsePromise = request.post(`/api/dev/replay/${RECORDING_BY_GAME[game.gameId]}?packets=80&intervalMs=12`, { timeout: 60_000 });
  const row = fieldRow(page, "CurrentLap");
  const value = row.locator("span.font-mono");
  const observed = new Set<string>();
  await expect
    .poll(
      async () => {
        observed.add(await value.innerText());
        return observed.size;
      },
      { timeout: 20_000, intervals: [60, 80, 100] },
    )
    .toBeGreaterThan(1);
  const response = await replayResponsePromise;
  expect(response.ok(), `${game.name} raw replay response`).toBe(true);
  const payload = (await response.json()) as { ok: boolean; recordingName: string; replayedPacketCount: number };
  expect(payload.ok, `${game.name} replay completed`).toBe(true);
  expect(payload.recordingName, `${game.name} recording provenance`).toBe(RECORDING_BY_GAME[game.gameId]);
  expect(payload.replayedPacketCount, `${game.name} replay packet count`).toBeGreaterThan(1);
}
async function assertCatalogField(page: Page, game: SeededGame, fieldCase: CatalogField): Promise<void> {
  const { variable, link } = catalogForField(game.gameId, fieldCase.field);
  const expectedCategory = categoryForLink(link);
  if (fieldCase.expectedCategory) expect(expectedCategory, `${game.name} ${fieldCase.field} catalog category`).toBe(fieldCase.expectedCategory);
  const row = fieldRow(page, fieldCase.field);
  await expect(row, `${game.name} ${fieldCase.field} catalog row`).toHaveCount(1);
  await expect(row, `${game.name} ${fieldCase.field} category`).toHaveAttribute("data-telemetry-category", expectedCategory);
  await expect(row, `${game.name} ${fieldCase.field} canonical unit`).toHaveAttribute("data-telemetry-unit", variable.canonicalUnit);
  if (link.kind === "unavailable") {
    await expect(row, `${game.name} ${fieldCase.field} unsupported presentation`).toContainText("Unavailable");
    await expect(row, `${game.name} ${fieldCase.field} unsupported provenance`).toHaveAttribute("data-telemetry-provenance", `unavailable:${link.reason}`);
    return;
  }
  await expect(row, `${game.name} ${fieldCase.field} provenance origin/artifact/source hash`).toHaveAttribute(
    "data-telemetry-provenance",
    `${link.provenance.origin}:${link.provenance.artifact}@${TELEMETRY_CATALOG.metadata.sourceHashes[link.provenance.artifact]}`,
  );
}

// Recording replay drives the server's single pipeline; games run in parallel only when each worker owns a server.
test.describe.configure({ mode: runtime.seededLanes.length > 1 ? "parallel" : "serial" });
for (const game of SEEDED_GAME_CASES) {
  test(`${game.name} raw telemetry presents catalog metadata`, async ({ page, request }) => {
    test.setTimeout(60_000);
    const browserErrors = collectBrowserErrors(page);
    await page.goto(`/${game.prefix}/raw`, { waitUntil: "domcontentloaded" });
    await replayRawRecording(page, request, game);
    for (const fieldCase of CATALOG_FIELDS) {
      const { link } = catalogForField(game.gameId, fieldCase.field);
      if (
        link.kind === "unavailable" ||
        fieldCase.field === "Speed" ||
        fieldCase.field === "CurrentLap" ||
        (game.gameId === "f1-2025" && fieldCase.field === "NumCylinders") ||
        (game.gameId === "iracing" && fieldCase.field === "TireTempFL")
      ) {
        await test.step(`${game.name} ${fieldCase.field} catalog category/unit/provenance`, async () => {
          await assertCatalogField(page, game, fieldCase);
        });
      }
    }
    expect(browserErrors.errors, `unexpected ${game.name} raw browser errors`).toEqual([]);
  });
}
