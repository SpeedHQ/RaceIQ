import { describe, expect, it } from "bun:test";
import { buildOverlayUrl, parseOverlayConfig } from "../../ui/lib/streaming-config";

describe("streaming config", () => {
  it("defaults malformed values and discards unknown keys", () => {
    expect(parseOverlayConfig({ widget: "other", unit: "km", extra: "x" })).toEqual({ widget: "driving", unit: "metric" });
    expect(parseOverlayConfig({ widget: "standings", unit: "imperial", extra: "x" })).toEqual({ widget: "standings", unit: "imperial" });
    expect(parseOverlayConfig({ widget: "recap" })).toEqual({ widget: "recap", unit: "metric" });
  });
  it("builds origin-preserving independently configured source URLs", () => {
    expect(buildOverlayUrl("https://raceiq.local:8443", { widget: "timing", unit: "imperial" }))
      .toBe("https://raceiq.local:8443/overlay?widget=timing&unit=imperial");
  });
  it("parses opacity within 0.2..1 and defaults to full", () => {
    expect(parseOverlayConfig({ widget: "fuel", opacity: "0.5" })).toEqual({ widget: "fuel", unit: "metric", opacity: 0.5 });
    expect(parseOverlayConfig({ opacity: 0.2 }).opacity).toBe(0.2);
    for (const bad of ["0.1", "1.5", "abc", "", "NaN", undefined, 0, 1, "1"]) expect(parseOverlayConfig({ opacity: bad }).opacity).toBeUndefined();
  });
  it("emits opacity only when set and not 1", () => {
    expect(buildOverlayUrl("http://x", { widget: "fuel", unit: "metric", opacity: 0.5 }))
      .toBe("http://x/overlay?widget=fuel&unit=metric&opacity=0.5");
    expect(buildOverlayUrl("http://x", { widget: "fuel", unit: "metric", opacity: 1 })).toBe("http://x/overlay?widget=fuel&unit=metric");
  });
});

describe("zoom param", () => {
  it("parses proximity and ignores anything else", () => {
    expect(parseOverlayConfig({ widget: "trackmap", zoom: "proximity" }).zoom).toBe("proximity");
    expect(parseOverlayConfig({ widget: "trackmap", zoom: "bogus" }).zoom).toBeUndefined();
  });

  it("emits zoom only for proximity", () => {
    expect(new URL(buildOverlayUrl("http://x", { widget: "trackmap", unit: "metric", zoom: "proximity" })).searchParams.get("zoom")).toBe("proximity");
    expect(new URL(buildOverlayUrl("http://x", { widget: "trackmap", unit: "metric" })).searchParams.has("zoom")).toBe(false);
    const zoomed = new URL(buildOverlayUrl("http://x", { widget: "trackmap", unit: "metric", zoom: "proximity", zoomLevel: 3.5 }));
    expect(parseOverlayConfig(Object.fromEntries(zoomed.searchParams)).zoomLevel).toBe(3.5);
    expect(parseOverlayConfig({ widget: "trackmap", zoom: "proximity", zoomLevel: "99" }).zoomLevel).toBeUndefined();
  });
});
