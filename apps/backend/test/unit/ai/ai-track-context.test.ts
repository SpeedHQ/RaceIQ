import { describe, test, expect } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "../../../src/games/init";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import { resolveTrack } from "@raceiq/backend-core/tracks/info";

initGameAdapters();
initServerGameAdapters();

/** The AI prompts must use curated turn labels and per-game sector boundaries. */
function trackIdFor(gameId: GameId, slug: string): string | undefined {
  const adapter = tryGetServerGame(gameId);
  for (let id = 0; id < 600; id++) {
    const nativeTrackId = String(id);
    if (adapter?.getSharedTrackName?.(nativeTrackId) === slug) return nativeTrackId;
  }
  return undefined;
}

describe("resolveTrack", () => {
  test("returns the slug, segments with turn numbers, and sectors", () => {
    const track = resolveTrack("f1-2025", trackIdFor("f1-2025", "spa")!);
    expect(track.slug).toBe("spa");
    expect(track.sectors.s1End).toBeGreaterThan(0);
    expect(track.sectors.s2End).toBeGreaterThan(track.sectors.s1End);
    expect(track.segments.filter((s) => s.number !== undefined).length).toBeGreaterThan(5);
  });

  test("names come from the shared facts, fractions from the game", () => {
    const f1 = resolveTrack("f1-2025", trackIdFor("f1-2025", "spa")!);
    const acc = resolveTrack("acc", trackIdFor("acc", "spa")!);
    const f1First = f1.segments.find((s) => s.type === "corner");
    const accFirst = acc.segments.find((s) => s.type === "corner");
    expect(f1First?.name).toBe(accFirst?.name);
    expect(f1First?.startFrac).not.toBe(accFirst?.startFrac);
    expect(f1.sectors.s1End).not.toBe(acc.sectors.s1End);
  });

  test("both games resolve to one facts file", () => {
    const f1 = resolveTrack("f1-2025", trackIdFor("f1-2025", "spa")!);
    const acc = resolveTrack("acc", trackIdFor("acc", "spa")!);
    expect(f1.facts).toEqual(acc.facts);
    expect(f1.name).toBe(acc.name);
  });

  test("no game or no track ID degrades instead of throwing", () => {
    const noGame = resolveTrack(undefined, "1");
    expect(noGame.slug).toBeUndefined();
    expect(noGame.segments).toEqual([]);
    expect(noGame.facts).toBeNull();
    expect(noGame.sectors.s1End).toBeGreaterThan(0);
    const noTrack = resolveTrack("f1-2025", null);
    expect(noTrack.slug).toBeUndefined();
    expect(noTrack.segments).toEqual([]);
    expect(noTrack.outline).toBeNull();
  });
});
