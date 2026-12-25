import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { GAME_CALLOUTS } from "@raceiq/live-engineer-core/race-events/games";
import { buildMatrix, type CalloutMatrix, type TelemetryCatalogView } from "@raceiq/live-engineer-core/race-events/matrix";
import { notBuilt } from "@raceiq/live-engineer-core/race-events/types";

const root = resolve(import.meta.dir, "../../../../..");
const matrixPath = "packages/live-engineer-core/src/race-events/generated/race-engineer-catalog.generated.json";
const docPath = "docs/reference/race-engineer-coverage.html";
const read = (path: string): string => readFileSync(resolve(root, path), "utf8").replaceAll("\r\n", "\n");

const telemetryCatalog = JSON.parse(read("packages/shared/telemetry/catalog/generated/telemetry-catalog.generated.json")) as TelemetryCatalogView;
const serialize = (matrix: CalloutMatrix): string => `${JSON.stringify(matrix, null, 2)}\n`;
const staleMessage = (path: string): string => `Stale ${path}; run bun run race-engineer:catalog`;

describe("race engineer catalog matrix", () => {
  const committed = JSON.parse(read(matrixPath)) as CalloutMatrix;
  const event = (id: string) => committed.events.find((candidate) => candidate.id === id)!;

  test("committed matrix is current", () => {
    const fresh = serialize(buildMatrix(GAME_CALLOUTS, telemetryCatalog));
    expect(read(matrixPath) === fresh ? "" : staleMessage(matrixPath)).toBe("");
  });

  test("changing a registration without regenerating leaves the committed matrix stale", () => {
    const changed = buildMatrix({
      ...GAME_CALLOUTS,
      lmu: { ...GAME_CALLOUTS.lmu, "proximity-spotter": notBuilt("detector-not-implemented", "changed") },
    }, telemetryCatalog);
    expect(serialize(changed) === read(matrixPath) ? "" : staleMessage(matrixPath)).toBe(staleMessage(matrixPath));
  });

  test("proximity-spotter status per game", () => {
    const games = event("proximity-spotter").games;
    for (const game of ["iracing", "acc", "f1-2025", "ac-evo", "lmu"]) expect(games[game]!.status).toBe("supported");
    for (const game of ["fm-2023", "ams2"]) expect(games[game]!.status).toBe("no-data");
  });

  test("incident-pileup is not supported for lmu", () => {
    const lmu = event("incident").games.lmu!;
    expect(lmu.status).toBe("partial");
    expect("variants" in lmu && lmu.variants["incident-pileup"]!.status).not.toBe("supported");
    expect("variants" in lmu && lmu.variants["incident-crash"]!.status).toBe("supported");
  });

  test("coverage doc shows the proximity-spotter statuses", () => {
    const row = read(docPath).split("\n").find((line) => line.startsWith(`<tr data-event="proximity-spotter">`))!;
    const [forza, f1, acc, evo, iracing, lmu, ams2] = [...row.matchAll(/<td class="(?!description")[^"]+">(.*?)<\/td>/g)].map((match) => match[1]!);
    expect([f1, acc, evo, iracing, lmu]).toEqual(["✅", "✅", "✅", "✅", "✅"]);
    expect([forza, ams2].every((cell) => cell!.startsWith("❌"))).toBe(true);
    expect(read(docPath)).toContain("race-events/");
  });
});
