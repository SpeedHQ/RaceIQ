import { beforeAll, describe, expect, test } from "bun:test";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import type { SetupRange } from "@raceiq/game-sdk/games/types";
import { getAcEvoCarRanges, getRuleTable } from "@raceiq/game-sdk/setups/rules/catalog";
import { getAcEvoCarByModel } from "@raceiq/game-ac-evo-metadata/racing/cars/ac-evo";
import rangesJson from "@raceiq/game-ac-evo-metadata/setup-ranges.json" with { type: "json" };
import { acEvoServerAdapter } from "../../src/index";

const ranges = rangesJson as unknown as Record<string, Record<string, SetupRange>>;
const slug = Object.keys(ranges)[0]!;

beforeAll(() => registerServerGame(acEvoServerAdapter));

describe("AC Evo registry-provided setup ranges", () => {
  test("slug resolves to the extracted ranges", () => {
    expect(getAcEvoCarRanges(slug)).toEqual(ranges[slug]!);
  });

  test("display name resolves to the same ranges as the slug", () => {
    const displayName = getAcEvoCarByModel(slug)?.name;
    expect(displayName).toBeTruthy();
    expect(getAcEvoCarRanges(displayName)).toEqual(ranges[slug]!);
  });

  test("unknown car has no ranges and keeps the base rule table", () => {
    expect(getAcEvoCarRanges("not-a-real-car")).toBeNull();
    expect(getRuleTable("ac-evo", "not-a-real-car")).toBe(getRuleTable("ac-evo"));
  });
});
