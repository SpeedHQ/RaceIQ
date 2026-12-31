import { describe, expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { featureFlags, setFeatureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import {
  gameIdForRoutePrefix,
  liveDashboardForGame,
  routePrefixForGameId,
  setupEngineerGameIdForRoutePrefix,
  supportsGameFeature,
  validateCompareSearch,
  validateTuneReviewSearch,
  validateTuneSearch,
} from "@raceiq/client-platform/routes/game-routes";
import { parseOptionalIdentityKey } from "@raceiq/frontend-pure/route-search";
import { validateAnalyseSearch } from "@raceiq/session-analyse/contracts";
import { validateSessionsSearch } from "@raceiq/sessions-page/contracts";

initGameAdapters();

describe("game route helpers", () => {
  test("resolves every supported route prefix and game id", () => {
    expect(gameIdForRoutePrefix("fm23")).toBe("fm-2023");
    expect(gameIdForRoutePrefix("f125")).toBe("f1-2025");
    expect(gameIdForRoutePrefix("acc")).toBe("acc");
    expect(gameIdForRoutePrefix("ac-evo")).toBe("ac-evo");
    expect(gameIdForRoutePrefix("iracing")).toBe("iracing");
    expect(gameIdForRoutePrefix("lmu")).toBe("lmu");
    expect(routePrefixForGameId("f1-2025")).toBe("f125");
    expect(routePrefixForGameId("unknown")).toBeUndefined();
    expect(gameIdForRoutePrefix("unknown")).toBeUndefined();
    expect(gameIdForRoutePrefix("")).toBeUndefined();
  });


  test("normalizes numeric URL identities without changing string keys", () => {
    const trackId = JSON.stringify(["Circuit Park", "Grand Prix"]);
    expect(parseOptionalIdentityKey(42)).toBe("42");
    expect(parseOptionalIdentityKey("0042")).toBe("0042");
    expect(parseOptionalIdentityKey(trackId)).toBe(trackId);
    for (const value of ["", NaN, Infinity, -Infinity, null, undefined, true, {}]) {
      expect(parseOptionalIdentityKey(value)).toBeUndefined();
    }
    expect(validateAnalyseSearch({ track: 12, car: 34 })).toMatchObject({ track: "12", car: "34" });
    expect(validateAnalyseSearch({ track: trackId, car: "McLaren 720S" })).toMatchObject({ track: trackId, car: "McLaren 720S" });
    expect(validateAnalyseSearch({ track: JSON.parse(trackId), car: "McLaren 720S" })).toMatchObject({ track: trackId, car: "McLaren 720S" });
    expect(validateCompareSearch({ track: JSON.parse(trackId), carA: "McLaren 720S", carB: "McLaren 720S" })).toMatchObject({ track: "Circuit Park", layout: "Grand Prix" });
    for (const value of [[], ["venue"], ["venue", ""], ["venue", 1], ["venue", "layout", "extra"]]) {
      expect(parseOptionalIdentityKey(value)).toBeUndefined();
    }
  });

  test("validates analysis search values and track tabs", () => {
    expect(validateAnalyseSearch({ track: "12", car: 34, lap: "bad", cursor: "15", viz: "3d", ai: "1", trackTab: "braking", ignored: "x" } as Record<string, unknown>)).toEqual({
      session: undefined,
      track: "12",
      car: "34",
      lap: undefined,
      laps: undefined,
      primary: undefined,
      cursor: 15,
      viz: "3d",
      ai: 1,
      view: undefined,
      tab: "braking",
    });
  });

  test("Spectate view validation preserves lap identities and the aligned cursor contract", () => {
    const selections = { track: "12", carA: "34", carB: "35", lapA: "8", lapB: "9", cursor: "15", ai: "1" };
    expect(validateCompareSearch({ ...selections, view: "spectate" })).toMatchObject({
      track: "12", carA: "34", carB: "35", lapA: 8, lapB: 9, cursor: 15, ai: 1, view: "spectate",
    });
    expect(validateCompareSearch({ ...selections, view: "compare" }).view).toBe("compare");
    expect(validateCompareSearch({ ...selections, view: "unsupported" }).view).toBeUndefined();
  });

  test("maps legacy imported sessions tab to Mine", () => {
    expect(validateSessionsSearch({ tab: "imported" })).toEqual({ tab: "mine" });
    expect(validateSessionsSearch({ tab: "others" })).toEqual({ tab: "others" });
    expect(validateSessionsSearch({ tab: "other" })).toEqual({ tab: undefined });
  });

  test("keeps the sessions filters beside the tab and drops invalid ones", () => {
    expect(validateSessionsSearch({ tab: "others", q: " spa ", favorites: true })).toEqual({ tab: "others", q: "spa", favorites: true });
    expect(validateSessionsSearch({ tab: "other", q: "", favorites: 1 })).toEqual({});
  });

  test("validates experiment search values", () => {
    expect(validateTuneSearch({ session: "live", lap: "4", view: "s2" })).toEqual({ session: "live", lap: 4, view: "s2" });
    expect(validateTuneSearch({ session: "bad", lap: "", view: "s0" })).toEqual({ session: undefined, lap: undefined, view: undefined });
    expect(validateTuneSearch({ session: "3", view: "overview" })).toEqual({ session: 3, lap: undefined, view: "overview" });
    expect(validateTuneReviewSearch({ laps: "1,2", lap: "4", view: "track", versionId: "9" })).toEqual({
      laps: "1,2",
      lap: 4,
      view: "track",
      tab: undefined,
      trackTab: undefined,
      versionId: 9,
    });
    expect(validateTuneReviewSearch({ laps: 1, view: "s0", versionId: "bad" })).toEqual({
      laps: undefined,
      lap: undefined,
      view: undefined,
      tab: undefined,
      trackTab: undefined,
      versionId: undefined,
    });
    for (const view of ["overview", "issues", "coaching", "time-loss", "track", "s2"] as const) expect(validateTuneReviewSearch({ view }).view).toBe(view);
    expect(validateTuneReviewSearch({ view: "track", trackTab: "throttle" }).trackTab).toBe("throttle");
    expect(validateTuneReviewSearch({ view: "track", trackTab: "unknown" }).trackTab).toBeUndefined();
  });

  test("gates F1 experiments behind their release flag", () => {
    const original = featureFlags();
    try {
      setFeatureFlags({ ...original, f1Experiments: true });
      expect(supportsGameFeature("f125", "experiments")).toBe(true);
      expect(setupEngineerGameIdForRoutePrefix("f125")).toBe("f1-2025");
      setFeatureFlags({ ...original, f1Experiments: false });
      expect(supportsGameFeature("f125", "experiments")).toBe(false);
      expect(setupEngineerGameIdForRoutePrefix("f125")).toBeUndefined();
      expect(supportsGameFeature("f125", "setups")).toBe(true);
      expect(supportsGameFeature("acc", "experiments")).toBe(true);
    } finally {
      setFeatureFlags(original);
    }
  });

  test("keeps feature support explicit", () => {
    expect(supportsGameFeature("iracing", "driver")).toBe(true);
    expect(supportsGameFeature("iracing", "experiments")).toBe(false);
    expect(supportsGameFeature("iracing", "raw")).toBe(true);
    expect(supportsGameFeature("ac-evo", "experiments")).toBe(true);
    expect(setupEngineerGameIdForRoutePrefix("iracing")).toBeUndefined();
    expect(supportsGameFeature("unknown", "raw")).toBe(false);
  });
});


test("AMS2 has measured Driver profiles without advertising unsupported setup workflows", () => {
  expect(supportsGameFeature("ams2", "driver")).toBe(true);
  expect(supportsGameFeature("ams2", "raw")).toBe(true);
  for (const game of ["ams2", "iracing"]) {
    expect(supportsGameFeature(game, "setups")).toBe(false);
    expect(supportsGameFeature(game, "experiments")).toBe(false);
  }
});

describe("live route dashboard dispatch", () => {
  test("selects the existing dashboard for each registered game", () => {
    expect(liveDashboardForGame("fm-2023")).toBe("forza");
    expect(liveDashboardForGame("f1-2025")).toBe("f1");
    expect(liveDashboardForGame("acc")).toBe("acc");
    expect(liveDashboardForGame("ac-evo")).toBe("acc");
    expect(liveDashboardForGame("lmu")).toBe("lmu");
    expect(liveDashboardForGame("raceroom")).toBe("forza");
  });
});
