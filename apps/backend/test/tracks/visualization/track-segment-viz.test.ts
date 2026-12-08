import { ROOT_DIR } from "@raceiq/backend-core/runtime/config/paths";
/**
 * Renders every curated track's named segments to SVG on the FM centerline —
 * same convention as the lap-detection visualizations: artifacts live in
 * packages/test-fixtures/e2e/output/track-segments/ and are committed, so any change to the
 * detector, alignment, or name lists shows up as a reviewable diff. Other
 * games' centerlines are still checked for alignment but not rendered.
 */
import { describe, test, expect } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import {
  autoTrackSegments,
  findCenterlines,
  generateTrackSegments,
  listAllCenterlines,
  listCuratedSlugs,
  loadCenterline,
} from "@raceiq/shared/racing/tracks/curation/generate";
import { loadTrackFacts } from "@raceiq/shared/racing/tracks/storage/meta";
import { generateSegmentSvg } from "@raceiq/test-support/tracks/segment-svg";
import { ALIGNED_GAME } from "@raceiq/test-support/tracks/known-gaps";

// Required before rendering: generateSegmentSvg resolves the game's coordinate
// system through the game registry, which is populated by side-effect
// registration.
initGameAdapters();

const OUTPUT_DIR = resolve(ROOT_DIR, "packages/test-fixtures/e2e/output/track-segments");
const AUTO_OUTPUT_DIR = resolve(ROOT_DIR, "packages/test-fixtures/e2e/output/track-segments-auto");

const slugs = listCuratedSlugs().filter((slug) => findCenterlines(slug, ALIGNED_GAME).length > 0);

// Wipe stale artifacts so removed tracks/games don't linger
rmSync(OUTPUT_DIR, { recursive: true, force: true });
mkdirSync(OUTPUT_DIR, { recursive: true });
rmSync(AUTO_OUTPUT_DIR, { recursive: true, force: true });
mkdirSync(AUTO_OUTPUT_DIR, { recursive: true });

describe("track segment visualizations", () => {
  for (const slug of slugs) {
    const facts = loadTrackFacts(slug)!;
    const { aligned } = generateTrackSegments(slug, facts, ALIGNED_GAME);

    for (const a of aligned) {
      test(`${slug} / ${a.gameId} renders`, () => {
        const outline = loadCenterline(a.file)!;
        generateSegmentSvg(
          outline,
          a.segments,
          null,
          `${facts.name} — ${a.gameId}`,
          resolve(OUTPUT_DIR, `${slug}-${a.gameId}.svg`),
          a.gameId,
        );
      });
    }
  }
});

describe("auto-detected segment visualizations (uncurated tracks)", () => {
  // Every FM centerline without a curated name list renders with sequential
  // T-number tokens — the browsable worklist for future corner-name curation.
  const curated = new Set(listCuratedSlugs());
  const uncurated = listAllCenterlines().filter(({ gameId, slug }) => {
    if (gameId !== ALIGNED_GAME) return false;
    const base = slug.replace(/-\d+$/, ""); // fm slugs embed the ordinal
    return !curated.has(base) && !curated.has(slug);
  });

  test("finds uncurated centerlines", () => {
    expect(uncurated.length).toBeGreaterThan(0);
  });

  for (const { gameId, slug, file } of uncurated) {
    test(`${slug} / ${gameId} renders auto segments`, () => {
      const outline = loadCenterline(file);
      expect(outline).not.toBeNull();
      const { segments, cornerCount, totalDist } = autoTrackSegments(outline!);
      expect(totalDist).toBeGreaterThan(0);
      if (cornerCount === 0) return; // ovals/speedways may have no threshold corners
      expect(segments.length).toBeGreaterThan(0);
      generateSegmentSvg(
        outline!,
        segments,
        null,
        `${slug} — ${gameId} (auto, uncurated)`,
        resolve(AUTO_OUTPUT_DIR, `${slug}-${gameId}.svg`),
        gameId,
      );
    });
  }
});
