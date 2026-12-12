import { describe, expect, it } from "bun:test";
import { buildOverlayUrl, parseOverlayConfig } from "../src/lib/streaming-config";

describe("streaming config", () => {
  it("defaults malformed values and discards unknown keys", () => {
    expect(parseOverlayConfig({ widget: "other", unit: "km", extra: "x" })).toEqual({ widget: "driving", unit: "metric" });
    expect(parseOverlayConfig({ widget: "nearby", unit: "imperial", extra: "x" })).toEqual({ widget: "nearby", unit: "imperial" });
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
    expect(buildOverlayUrl("http://x", { widget: "fuel", unit: "metric", host: "window", opacity: 0.5 }))
      .toBe("http://x/overlay?widget=fuel&unit=metric&host=window&opacity=0.5");
    expect(buildOverlayUrl("http://x", { widget: "fuel", unit: "metric", opacity: 1 })).toBe("http://x/overlay?widget=fuel&unit=metric");
  });
});
