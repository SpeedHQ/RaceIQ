import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildTrackGuideContext, getAvailableTrackGuides, getTrackGuide } from "@raceiq/assistant/ai/track-guides";
import { SHARED_DIR } from "@raceiq/shared/platform/runtime/data-paths";
import type { ResolvedTrackGuide, TrackGuideFile } from "@raceiq/shared/racing/tracks/guide/types";

const guideFile = (path: string) => JSON.parse(readFileSync(resolve(SHARED_DIR, "tracks", "guides", path), "utf-8")) as TrackGuideFile;
const facts = (guide: ResolvedTrackGuide) => guide.corners.map(({ label, numbers, priority }) => ({ label, numbers, priority }));

test("the coach gets the same English guide after a German one was shown", () => {
  for (const slug of getAvailableTrackGuides()) {
    const before = buildTrackGuideContext(slug, { slug });
    expect(getTrackGuide(slug, { slug }, "de")?.locale).toBe("de");
    expect(buildTrackGuideContext(slug, { slug })).toBe(before);
    expect(before).toContain(guideFile(`${slug}.json`).character);
  }
});

test("the coach gets the English guide when it asks for a track by its German file path", () => {
  const context = buildTrackGuideContext("de/spa");
  expect(context).toBe(buildTrackGuideContext("spa"));
  expect(context).toContain(guideFile("spa.json").character);
});

test("a German guide keeps the English labels, turn numbers, order and priority", () => {
  for (const slug of getAvailableTrackGuides()) {
    const en = getTrackGuide(slug, { slug })!;
    const de = getTrackGuide(slug, { slug }, "de")!;
    expect(en.locale).toBe("en");
    expect(facts(de)).toEqual(facts(en));
    expect(de.character).toBe(guideFile(`de/${slug}.json`).character);
    expect(de.character).not.toBe(en.character);
  }
});

test("a corner without turn numbers keeps its English name", () => {
  const unnumbered = guideFile("austin-national.json").corners[0];
  expect(unnumbered.numbers).toBeUndefined();
  expect(getTrackGuide("austin-national", { slug: "austin-national" }, "de")!.corners[0].label).toBe(unnumbered.name);
});

test("two German notes for one corner are merged like the English ones", () => {
  const [first, second] = ["degner-1", "degner-2"].map((key) => guideFile("de/suzuka.json").corners.find((corner) => corner.key === key)!);
  const degner = getTrackGuide("suzuka", { slug: "suzuka" }, "de")!.corners.find((corner) => corner.numbers?.includes(8))!;
  expect(degner).toMatchObject({
    numbers: [8, 9],
    type: `${first.type}; ${second.type}`,
    technique: `${first.technique} ${second.technique}`,
    trap: `${first.trap}; ${second.trap}`,
  });
});

test("a layout that shares the main circuit's guide is translated too", () => {
  expect(getTrackGuide("Watkins Glen", { slug: "watkins-glen-inner-loop" }, "de")).toMatchObject({ id: "watkins-glen", locale: "de" });
});
