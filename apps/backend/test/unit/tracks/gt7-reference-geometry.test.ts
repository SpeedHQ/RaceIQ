import { describe, expect, test } from "bun:test";
import { gt7ServerAdapter } from "@raceiq/game-gt7";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import { resolveLapSegments, resolveTrackBoundaryReference } from "@raceiq/backend-core/lap-analysis/insights";
import { resolveTrack } from "@raceiq/backend-core/tracks/info";
import { trackRoutes, resolveTrackSegments } from "@raceiq/tracks-catalogue/server";

registerServerGame(gt7ServerAdapter);

describe("GT7 track catalogue and analysis", () => {
  test("uses the same approximate West zones for the catalogue, lap analysis and race engineer", async () => {
    const id = "a0b68f";
    const outline = gt7ServerAdapter.trackGeometry?.outline(id);
    const catalogue = await resolveTrackSegments(id, "gt7");
    expect(outline?.length).toBeGreaterThan(300);
    expect(catalogue.source).toBe("auto");
    expect(catalogue.segments.filter((s) => s.type === "corner").length).toBe(18);
    expect(resolveLapSegments("gt7", id)).toEqual(catalogue.segments);
    expect(resolveTrack("gt7", id).segments).toEqual(catalogue.segments);
    expect(resolveTrackBoundaryReference("gt7", id).source).toBe("unavailable");
    const response = await trackRoutes.request(`/api/tracks/${id}/corners?gameId=gt7`);
    expect(response.status).toBe(200);
    const corners = await response.json() as { label: string }[];
    expect(corners.length).toBe(18);
    expect(corners.every((corner) => corner.label.startsWith("Estimated zone "))).toBe(true);
    const sectors = await trackRoutes.request(`/api/track-sectors/${id}?gameId=gt7`);
    expect(sectors.status).toBe(200);
    const payload = await sectors.json() as { segments: { estimated?: boolean; type: string }[] };
    expect(payload.segments.filter((s) => s.type === "corner").every((s) => s.estimated)).toBe(true);
  });

  test("does not substitute a different layout for a missing survey", async () => {
    expect(gt7ServerAdapter.trackGeometry?.outline("c7e77c")).toBeNull();
    expect((await resolveTrackSegments("c7e77c", "gt7")).source).toBe("none");
    expect(resolveLapSegments("gt7", "c7e77c")).toEqual([]);
  });
});
