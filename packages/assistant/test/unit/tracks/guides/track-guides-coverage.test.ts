import { ROOT_DIR } from "@raceiq/runtime-config/paths";
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildTrackGuideContext, getTrackGuide } from "@raceiq/assistant/ai/track-guides";
import { parseCsvLine } from "@raceiq/shared/core/csv";
import { turnNumbers } from "@raceiq/shared/racing/tracks/segment-label";
import { loadTrackFacts } from "@raceiq/shared/racing/tracks/storage/meta";

function parseCsv(path: string): Record<string, string>[] {
  const lines = readFileSync(path, "utf-8").trim().split(/\r?\n/);
  const headers = parseCsvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const cells = parseCsvLine(line);
    const row: Record<string, string> = {};
    headers.forEach((h, i) => {
      row[h] = cells[i] ?? "";
    });
    return row;
  });
}

function coverage(names: string[]): { covered: string[]; missing: string[]; ratio: number } {
  const covered: string[] = [];
  const missing: string[] = [];
  for (const name of names) {
    if (buildTrackGuideContext(name)) covered.push(name);
    else missing.push(name);
  }
  return { covered, missing, ratio: names.length === 0 ? 1 : covered.length / names.length };
}

const root = join(ROOT_DIR, ".");

describe("track guide coverage — real-world circuits", () => {
  test("F1 Madrid resolves its own guide", () => expect(getTrackGuide("Madrid")?.id).toBe("madrid"));

  test("F1 2025 calendar has full guide coverage", () => {
    const rows = parseCsv(join(root, "packages/game-f1-2025-metadata/assets/catalog/tracks.csv"));
    // The catalog also contains F1 2026 identities; this assertion covers F1 25 entries only.
    const names = [...new Set(rows.filter((r) => Number(r.ordinal) <= 32).map((r) => r.name))];
    const { covered, missing, ratio } = coverage(names);
    console.log(`F1 2025: ${covered.length}/${names.length} covered. Missing: ${missing.join(", ")}`);
    expect(ratio).toBe(1);
  });

  test("ACC real circuits have full guide coverage", () => {
    const rows = parseCsv(join(root, "packages/game-acc-metadata/assets/catalog/tracks.csv"));
    const names = [...new Set(rows.map((r) => r.name))];
    const { covered, missing, ratio } = coverage(names);
    console.log(`ACC: ${covered.length}/${names.length} covered. Missing: ${missing.join(", ")}`);
    expect(ratio).toBe(1);
  });

  test("AC Evo real circuits have full guide coverage", () => {
    const rows = parseCsv(join(root, "packages/game-ac-evo-metadata/assets/catalog/tracks.csv"));
    const names = [...new Set(rows.map((r) => r.name))];
    const { covered, missing, ratio } = coverage(names);
    console.log(`AC Evo: ${covered.length}/${names.length} covered. Missing: ${missing.join(", ")}`);
    expect(ratio).toBe(1);
  });
});

describe("track guide coverage — FM 2023 (real + fictional circuits)", () => {
  test("full track list has full guide coverage", () => {
    const rows = parseCsv(join(root, "packages/game-fm-2023-metadata/assets/catalog/tracks.csv"));
    const names = [...new Set(rows.map((r) => r.name))];
    const { covered, missing, ratio } = coverage(names);
    console.log(
      `FM 2023: ${covered.length}/${names.length} covered (${(ratio * 100).toFixed(0)}%). Missing: ${missing.join(", ")}`
    );
    expect(ratio).toBe(1);
  });
});

describe("FM 2023 fictional circuits", () => {
  const circuits = ["eaglerock", "grand-oak", "hakone", "maple-valley", "sunset-peninsula"];

  test("only the layout a guide was written for shows it", () => {
    const rows = parseCsv(join(root, "packages/game-fm-2023-metadata/assets/catalog/tracks.csv"));
    const layouts = rows.filter((r) => circuits.some((slug) => r.commonTrackName === slug || r.commonTrackName.startsWith(`${slug}-`)));
    const wrong = layouts.filter((r) => (getTrackGuide(r.name, { slug: r.commonTrackName })?.id ?? null) !== (circuits.includes(r.commonTrackName) ? r.commonTrackName : null));
    expect(layouts.length).toBeGreaterThan(circuits.length);
    expect(wrong.map((r) => r.commonTrackName)).toEqual([]);
  });

  test("each guide covers every turn once, in order", () => {
    for (const slug of circuits) {
      const turns = getTrackGuide(slug, { slug })!.corners.flatMap((corner) => corner.numbers ?? []);
      expect(turns).toEqual(loadTrackFacts(slug)!.corners.flatMap(turnNumbers));
    }
  });
});

describe("names that contain another circuit", () => {
  test.each(["Homestead Miami Speedway", "Homestead-Miami Speedway"])("%s is not the Miami street circuit", (name) => {
    expect(getTrackGuide(name)?.id).toBe("homestead");
    expect(getTrackGuide("Miami International Autodrome")?.id).toBe("miami");
  });

  test.each(["Las Vegas Motor Speedway", "Lucas Oil Indianapolis Raceway Park"])("%s has no guide", (name) => {
    expect(getTrackGuide(name)).toBeNull();
  });

  test("a 24-hour race name keeps its own circuit", () => {
    expect(getTrackGuide("Le Mans 24h 2005")?.id).toBe("le-mans");
    expect(getTrackGuide("Nürburgring 24h")?.id).toBe("nordschleife");
    expect(getTrackGuide("Nürburgring Combined - Gesamtstrecke 24h")?.id).toBe("nordschleife");
  });
});

/** Tracks under the names the app shows; iRacing adds the layout to the name. */
function gameTracks(game: string): { id: string; layout: string; name: string; slug: string }[] {
  return parseCsv(join(root, `packages/game-${game}-metadata/assets/catalog/tracks.csv`)).map((r) => ({
    id: r.ordinal ?? r.id,
    layout: r.layout ?? r.variant,
    name: game === "iracing" && r.variant ? `${r.name} - ${r.variant}` : r.name,
    slug: r.commonTrackName,
  }));
}

describe("alternate layouts", () => {
  test.each(["ac-evo", "acc", "ams2", "f1-2025", "fm-2023", "iracing"])("%s layouts show their own guide or none", (game) => {
    const rows = gameTracks(game);
    const borrowed = rows.flatMap((r) => {
      const id = getTrackGuide(r.name, { slug: r.slug })?.id;
      return id && id !== r.slug ? [[r.slug || r.name, id]] : [];
    });
    expect(rows.length).toBeGreaterThan(0);
    expect(Object.fromEntries(borrowed)).toEqual(
      game === "ac-evo" ? { "paul-ricard-1c-v2": "paul-ricard", "watkins-glen-inner-loop": "watkins-glen" } : {}
    );
  });

  test.each([
    ["Road_Atlanta_2005", "road-atlanta"],
    ["Interlagos_1991", "interlagos"],
    ["Nordschleife_2020", "nurburgring-nord"],
    ["Nordschleife_2025_tourist", "nurburgring-nord"],
    ["Nordschleife_2025_24hr", "nordschleife"],
    ["Silverstone_Natl_2019", "silverstone-national"],
    ["Sebring_School", "sebring-school"],
    ["Watkins_Glen_S", "watkins-glen-s"],
    ["Watkins_Glen_STT", "watkins-glen-s-inner-loop"],
    ["Barcelona_1991", null],
    ["Silverstone_1975_No_Chicane", null],
    ["Silverstone_1991", null],
    ["Silverstone_2001", null],
    ["Watkins_Glen_GP", null],
    ["Le_Mans_24h_2005", null],
  ])("AMS2 %s shows %p", (layout, expected) => {
    const track = gameTracks("ams2").find((r) => r.layout === layout)!;
    expect(getTrackGuide(track.name, { slug: track.slug })?.id ?? null).toBe(expected);
  });

  test.each([
    ["iracing", "509", "portimao"],
    ["iracing", "255", "nurburgring"],
    ["iracing", "244", "monza-curva-grande"],
    ["iracing", "174", "suzuka-east"],
    ["iracing", "103", null],
    ["iracing", "232", null],
    ["iracing", "148", null],
    ["f1-2025", "25", "hanoi"],
    ["f1-2025", "42", "madrid"],
    ["f1-2025", "18", "sochi"],
    ["f1-2025", "22", null],
    ["f1-2025", "39", null],
    ["f1-2025", "40", null],
    ["f1-2025", "41", null],
  ])("%s track %s shows %p", (game, id, expected) => {
    const track = gameTracks(game).find((r) => r.id === id)!;
    expect(getTrackGuide(track.name, { slug: track.slug })?.id ?? null).toBe(expected);
  });

  test.each([
    ["Watkins Glen International - GP", "watkins-glen", false],
    ["Watkins Glen International - Grand Prix", "watkins-glen", false],
    ["Watkins Glen International - GP Inner Loop", "watkins-glen-inner-loop", true],
    ["Watkins Glen International - Grand Prix with Inner Loop", "watkins-glen", true],
    ["Watkins Glen", "watkins-glen", true],
  ])("%s covers the Inner Loop only when the layout drives it", (name, slug, drives) => {
    for (const locale of ["en", "de"] as const) {
      const corners = getTrackGuide(name, { slug }, locale)!.corners;
      expect(corners.some(({ numbers }) => numbers?.includes(5))).toBe(drives);
      expect(corners.some(({ numbers }) => numbers?.includes(8))).toBe(true);
    }
    expect(buildTrackGuideContext(name, { slug }).includes("chicane")).toBe(drives);
  });

  test("a layout named after its own guide shows it without a slug", () => {
    expect(getTrackGuide("Silverstone National Circuit", { slug: undefined })?.id).toBe("silverstone-national");
  });
});
