import { describe, expect, test } from "bun:test";
import { MAX_OVERLAY_PLACEMENTS, OVERLAY_WIDGET_SIZES, type OverlayLayoutV1 } from "../../contracts/layout";
import {
  addPlacement,
  bringPlacementToFront,
  canAddPlacement,
  clampPlacementField,
  effectiveLayout,
  isDirty,
  removePlacement,
  setPlacementMapZoom,
  setPlacementMapZoomLevel,
  setPlacementAudibleCountdown,
  updatePlacement,
} from "../../ui/lib/overlay-layout-edit";
import { availableLayoutName } from "../../ui/lib/overlay-layout-document";

const empty: OverlayLayoutV1 = { version: 1, unit: "metric", placements: [] };

function full(): OverlayLayoutV1 {
  let layout = empty;
  for (let i = 0; i < MAX_OVERLAY_PLACEMENTS; i++) layout = addPlacement(layout, "fuel", `id-${i}`);
  return layout;
}

describe("overlay layout editing", () => {
  test("a taken layout name is numbered, ignoring case, and stays within the name limit", () => {
    const saved = (...names: string[]) => names.map((name) => ({ id: name, gameId: "acc", name, layout: empty, updatedAt: "2026-01-01T00:00:00.000Z" }));
    expect(availableLayoutName("Race starter", [])).toBe("Race starter");
    expect(availableLayoutName("Race starter", saved("race starter", "Race starter 2"))).toBe("Race starter 3");
    expect(availableLayoutName("x".repeat(40), saved("x".repeat(40)))).toBe(`${"x".repeat(38)} 2`);
  });

  test("bring to front moves a placement to the top layer and is a no-op when already topmost", () => {
    const layout = addPlacement(addPlacement(addPlacement(empty, "fuel", "a"), "tires", "b"), "fuel", "c");
    expect(bringPlacementToFront(layout, "a").placements.map((p) => p.id)).toEqual(["b", "c", "a"]);
    expect(bringPlacementToFront(layout, "c")).toBe(layout);
  });

  test("add uses widget default size and the given id", () => {
    const layout = addPlacement(empty, "tires", "abc");
    expect(layout.placements).toHaveLength(1);
    expect(layout.placements[0]).toMatchObject({ id: "abc", widget: "tires", enabled: true, monitor: null, opacity: 1, ...OVERLAY_WIDGET_SIZES.tires });
  });

  test("add is blocked at the placement cap", () => {
    const layout = full();
    expect(layout.placements).toHaveLength(MAX_OVERLAY_PLACEMENTS);
    expect(canAddPlacement(layout)).toBe(false);
    expect(addPlacement(layout, "flags", "extra")).toBe(layout);
  });

  test("update clamps to contract bounds and keeps previous value for NaN", () => {
    const layout = addPlacement(empty, "delta", "a");
    const next = updatePlacement(layout, "a", { width: 99999, height: 1, opacity: 5, x: 12.6 });
    expect(next.placements[0]).toMatchObject({ width: 3840, height: 40, opacity: 1, x: 13 });
    expect(updatePlacement(layout, "a", { opacity: 0 }).placements[0]!.opacity).toBe(0.2);
    expect(clampPlacementField("width", Number.NaN, 420)).toBe(420);
  });

  test("update and remove touch only the target placement", () => {
    const layout = addPlacement(addPlacement(empty, "fuel", "a"), "flags", "b");
    const toggled = updatePlacement(layout, "b", { enabled: false });
    expect(toggled.placements[0]).toBe(layout.placements[0]);
    expect(toggled.placements[1]!.enabled).toBe(false);
    expect(removePlacement(toggled, "a").placements.map((p) => p.id)).toEqual(["b"]);
  });

  test("local draft wins over a remote server update until discarded", () => {
    const draft = addPlacement(empty, "fuel", "local");
    const remote = addPlacement(empty, "flags", "remote");
    expect(effectiveLayout(draft, remote)).toBe(draft);
    expect(effectiveLayout(null, remote)).toBe(remote);
    expect(isDirty(draft, remote)).toBe(true);
    expect(isDirty(null, remote)).toBe(false);
    expect(isDirty(structuredClone(remote), remote)).toBe(false);
  });
});

describe("setPlacementMapZoom", () => {
  const base = { enabled: true, monitor: null, x: 0, y: 0, width: 300, height: 300, opacity: 1 } as const;
  const layout: OverlayLayoutV1 = {
    version: 1,
    unit: "metric",
    placements: [{ ...base, id: "map", widget: "trackmap" }, { ...base, id: "rel", widget: "relative" }],
  };

  test("sets zoom on the track map only", () => {
    expect(setPlacementMapZoom(layout, "map", "proximity").placements[0]?.mapZoom).toBe("proximity");
    expect(setPlacementMapZoom(layout, "rel", "proximity")).toEqual(layout);
  });

  test("zoom and audible countdown changes count as unsaved", () => {
    expect(isDirty(setPlacementMapZoom(layout, "map", "proximity"), layout)).toBe(true);
    expect(isDirty(setPlacementMapZoomLevel(layout, "map", 4), layout)).toBe(true);
    const brake: OverlayLayoutV1 = { ...layout, placements: [{ ...base, id: "brake", widget: "brakepoints" }] };
    expect(isDirty(setPlacementAudibleCountdown(brake, "brake", true), brake)).toBe(true);
  });
});
