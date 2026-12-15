import type { GameId } from "@raceiq/shared/games/ids";

const sparse = (name: string) => `packages/test-fixtures/artifacts/sessions/${name}/fixture.json`;

export const LMU_MULTIPLAYER_FIXTURE_PARTS = [
  "packages/game-lmu/test/fixtures/laps/lmu-2026-10-22T21-59-41-929Z-f9c5a07c-aa24-42bb-a574-50784313fe93.bin.gz.part01",
  "packages/game-lmu/test/fixtures/laps/lmu-2026-10-22T21-59-41-929Z-f9c5a07c-aa24-42bb-a574-50784313fe93.bin.gz.part02",
  "packages/game-lmu/test/fixtures/laps/lmu-2026-10-22T21-59-41-929Z-f9c5a07c-aa24-42bb-a574-50784313fe93.bin.gz.part03",
  "packages/game-lmu/test/fixtures/laps/lmu-2026-10-22T21-59-41-929Z-f9c5a07c-aa24-42bb-a574-50784313fe93.bin.gz.part04",
  "packages/game-lmu/test/fixtures/laps/lmu-2026-10-22T21-59-41-929Z-f9c5a07c-aa24-42bb-a574-50784313fe93.bin.gz.part05",
  "packages/game-lmu/test/fixtures/laps/lmu-2026-10-22T21-59-41-929Z-f9c5a07c-aa24-42bb-a574-50784313fe93.bin.gz.part06",
  "packages/game-lmu/test/fixtures/laps/lmu-2026-10-22T21-59-41-929Z-f9c5a07c-aa24-42bb-a574-50784313fe93.bin.gz.part07",
  "packages/game-lmu/test/fixtures/laps/lmu-2026-10-22T21-59-41-929Z-f9c5a07c-aa24-42bb-a574-50784313fe93.bin.gz.part08",
] as const;
export const LMU_OPPONENT_COLD_LOAD_FIXTURE_PARTS = [sparse("lmu-2026-09-22T21-18-23-218Z")] as const;
export const FIXTURES: Record<GameId, string[]> = {
  "fm-2023": [sparse("fm-2023-2026-04-09T21-55-03-186Z"), sparse("fm-2023-with-pitting")],
  "f1-2025": [sparse("f1-2025-2026-04-22T11-42-43-029Z")],
  acc: [
    "packages/test-fixtures/artifacts/sessions/acc-2026-04-10T02-59-28-972Z.bin.gz",
    sparse("acc-2026-04-23T16-42-16-158Z"),
  ],
  "ac-evo": [sparse("session-ac-evo-mid-2026-04-21T20-24-34-810Z"), sparse("ac-evo-eifel-restart-2026-12-12")],
  iracing: [
    sparse("iracing-road-america-gt3"),
    "packages/test-fixtures/artifacts/sessions/iracing-daytona-am-vantage-gt3-pit.bin.gz",
    "packages/test-fixtures/artifacts/sessions/iracing-navarra-mx5-2026-10-19.ibt",
  ],
  ams2: [sparse("ams2-race-pit-stop")],
  lmu: [...LMU_MULTIPLAYER_FIXTURE_PARTS],
};
