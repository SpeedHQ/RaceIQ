import { describe, expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters } from "@raceiq/game-servers";
import { replayMoment as replayRecordedMoment, type MomentCallout } from "../../scripts/moment-snapshot";
import expectedCallouts from "../moment-callouts.json";

initGameAdapters();
initServerGameAdapters();

const replayed = new Map<string, readonly MomentCallout[]>();
const replayMoment = (name: string): readonly MomentCallout[] => {
  const cached = replayed.get(name);
  if (cached) return cached;
  const callouts = replayRecordedMoment(name);
  replayed.set(name, callouts);
  return callouts;
};
const only = (name: string, prefix: string): MomentCallout[] => replayMoment(name).filter((callout) => callout.key.startsWith(prefix));
const textsOf = (name: string, prefix: string): string[] => only(name, prefix).map((callout) => callout.text);
const keysOf = (name: string): string[] => replayMoment(name).map((callout) => callout.key);
const carWarnings = (name: string): string[] => keysOf(name).filter((key) => key.startsWith("hazard-") || key.startsWith("incident-"));

/** Unmodified slices of recorded sessions, checked against their hash; see scripts/capture-moment.ts to add one. */
describe("Race Engineer on moments from real AC Evo sessions", () => {
  test("cars whose position updates pause are not called stopped or crashed", () => {
    expect(carWarnings("paused-position-updates")).toEqual([]);
  });

  test("a car braking for a corner before the player is not called slow", () => {
    expect(carWarnings("car-ahead-braking-earlier")).toEqual([]);
  });

  test("a car at normal corner speed is not called slow before the player has driven that corner", () => {
    expect(carWarnings("normal-pace-first-pass")).toEqual([]);
  });

  test("a car that spun is still called slow", () => {
    expect(carWarnings("spun-car-ahead")).toEqual(["hazard-slow-ahead"]);
  });

  test("a car that slows and then stops is called once, while still slow, with its side", () => {
    expect(textsOf("stopped-car-ahead", "hazard-")).toEqual([expect.stringMatching(/^Caution left side/)]);
  });

  test("mid-lap pace is called on lap two after an out lap and track-limit invalidations", () => {
    expect(replayMoment("pace-on-invalid-laps").filter((callout) => callout.key === "pace-update").map((callout) => callout.text))
      .toEqual([expect.stringContaining("one point eight seconds")]);
  });

  test("a place gained on lap one of an online race is called", () => {
    expect(replayMoment("lap-one-overtake").filter((callout) => callout.key === "position-changed").map((callout) => callout.text))
      .toEqual([expect.stringContaining("P eighteen"), expect.stringContaining("P seventeen")]);
  });

  test("a risky driver call names the car that is next to the player", () => {
    expect(only("risky-car-ahead", "risky-driver-").map(({ key, about }) => [key, about])).toEqual([["risky-driver-ahead", "2003526800"]]);
    expect(only("risky-car-behind", "risky-driver-").map(({ key, about }) => [key, about])).toEqual([["risky-driver-behind", "71372827"]]);
  });

  test("a slow car call says which side the car is on", () => {
    expect(textsOf("lap-one-overtake", "hazard-slow-ahead")).toEqual([expect.stringMatching(/^Caution right side/)]);
    expect(textsOf("track-cut", "hazard-slow-ahead")).toEqual([expect.stringMatching(/^Caution right side/)]);
  });

  test("a car rejoining at the player's speed is not called slow", () => {
    expect(carWarnings("risky-car-ahead")).toEqual([]);
  });

  test("the gap to the car ahead closing and the car behind dropping back are both called", () => {
    expect(only("closing-on-car-ahead", "gap-").map((callout) => callout.key)).toEqual(["gap-ahead-closing", "gap-behind-growing"]);
  });

  test("a real crash is called within a second and a half of the car stopping, along with its flags", () => {
    const [crash, ...others] = only("crash-ahead", "incident-");
    expect(others).toEqual([]);
    expect(crash?.text).toBe("Incident ahead. Cars off track.");
    expect(crash!.atS).toBeLessThan(487);
    expect(textsOf("crash-ahead", "flag-change").map((text) => text.toLowerCase()))
      .toEqual([expect.stringContaining("white"), expect.stringContaining("yellow"), expect.stringContaining("clear")]);
  });

  test("two cars stopped together are one multi-car call", () => {
    expect(textsOf("multi-car-crash-ahead", "incident-")).toEqual(["Multi-car incident ahead. Cars off track."]);
  });

  test("a place gained late in the race is called", () => {
    expect(textsOf("pass-for-third", "position-changed")).toEqual([expect.stringContaining("P three")]);
  });

  test("places that change while the player sits in the garage are not called", () => {
    expect(replayMoment("places-gained-in-garage")).toEqual([]);
  });

  test("time left, last lap, checkered flag and finishing place are called once each", () => {
    expect(textsOf("race-finish", "race-time-remaining")).toEqual([expect.stringMatching(/two minutes/i)]);
    expect(only("race-finish", "final-lap")).toHaveLength(1);
    expect(textsOf("race-finish", "flag-change")).toContainEqual(expect.stringMatching(/checkered/i));
    expect(textsOf("race-finish", "race-finished")).toEqual([expect.stringContaining("P three")]);
  });

  test("a race that runs one lap past zero gets its last-lap call when that lap starts", () => {
    expect(only("time-up-one-more-lap", "final-lap").map((callout) => Math.round(callout.atS))).toEqual([181, 289]);
  });

  test.each([
    ["track-cut", "track-cut"],
    ["front-damage", "damage-reported"],
    ["heavy-traffic", "heavy-traffic-ahead"],
    ["practice-lap-position", "position-changed"],
    ["cars-battling-ahead", "battle-ahead"],
    ["fuel-to-finish", "fuel-to-finish"],
    ["fuel-to-finish", "push-now"],
  ])("%s calls %s once", (name, key) => {
    expect(only(name, key)).toHaveLength(1);
  });

  test("the spotter calls a car alongside and then clear", () => {
    expect(keysOf("car-alongside").filter((key) => key.startsWith("spotter-")))
      .toEqual(["spotter-car-right", "spotter-clear-right", "spotter-car-right", "spotter-clear-right"]);
  });

  test.each(Object.entries(expectedCallouts))("%s has no missing or extra calls", (name, expected) => {
    expect(replayMoment(name).map((callout) => `${callout.atS.toFixed(1)} ${callout.key}`)).toEqual(expected);
  });
});
