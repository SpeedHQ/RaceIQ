import { packRepositoryPath, savePackRepositoryFile } from "@raceiq/shared/racing/tracks/storage/pack-repository";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getOrdinalOutline } from "@raceiq/game-catalogs/racing/tracks/recording/outlines";
import { getAllIRacingTracks } from "@raceiq/game-iracing-metadata/racing/tracks/catalogs/iracing";
import { getIRacingOfficialOutline } from "@raceiq/game-iracing-metadata/racing/tracks/official-outline";
import { parseCsvLine } from "@raceiq/shared/core/csv";
import { gameCatalogDir } from "@raceiq/shared/platform/runtime/data-paths";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";
import { loadTrackGeometryCenterline, trackGeometrySource } from "@raceiq/shared/racing/tracks/storage/meta";

const OUTPUT_FILE = { kind: "catalog", gameId: "iracing", path: "racing/tracks/segment-offsets.json" } as const;
packRepositoryPath(OUTPUT_FILE);
const SAMPLES = 1024;
/** Shape error above which two outlines are not the same layout. */
const MAX_SHAPE_ERROR = 0.04;
/** Offsets below this are within outline sampling noise. */
const MIN_OFFSET = 0.005;

/** AC Evo has Fuji segments but no outline to compare, so this comes from iRacing's own turn labels. */
const MANUAL_OFFSETS = new Map<number, number>([[444, -0.064]]);

/** Evenly spaced points, centred and scaled so outlines from different games compare directly. */
function normalisedLoop(outline: Point[]): Point[] {
  const steps = outline.map((point, index) => {
    const next = outline[(index + 1) % outline.length]!;
    return Math.hypot(next.x - point.x, next.z - point.z);
  });
  const total = steps.reduce((sum, step) => sum + step, 0);
  const loop: Point[] = [];
  let index = 0;
  let travelled = 0;
  for (let sample = 0; sample < SAMPLES; sample++) {
    const target = sample / SAMPLES * total;
    while (travelled + steps[index]! <= target) travelled += steps[index++]!;
    const from = outline[index]!;
    const to = outline[(index + 1) % outline.length]!;
    const t = (target - travelled) / steps[index]!;
    loop.push({ x: from.x + (to.x - from.x) * t, z: from.z + (to.z - from.z) * t });
  }
  const cx = loop.reduce((sum, point) => sum + point.x, 0) / SAMPLES;
  const cz = loop.reduce((sum, point) => sum + point.z, 0) / SAMPLES;
  const scale = Math.sqrt(loop.reduce((sum, point) => sum + (point.x - cx) ** 2 + (point.z - cz) ** 2, 0) / SAMPLES);
  return loop.map((point) => ({ x: (point.x - cx) / scale, z: (point.z - cz) / scale }));
}

/** Start shift that best overlays `source` on `target`, over every rotation. */
function matchStart(target: Point[], source: Point[]): { offset: number; error: number } {
  const a = normalisedLoop(target);
  const b = normalisedLoop(source);
  let best = 0;
  let bestShift = 0;
  for (let shift = 0; shift < SAMPLES; shift++) {
    let real = 0;
    let imaginary = 0;
    for (let index = 0; index < SAMPLES; index++) {
      const p = a[(index + shift) % SAMPLES]!;
      const q = b[index]!;
      real += p.x * q.x + p.z * q.z;
      imaginary += p.z * q.x - p.x * q.z;
    }
    const overlap = Math.hypot(real, imaginary) / SAMPLES;
    if (overlap > best) {
      best = overlap;
      bestShift = shift;
    }
  }
  const offset = bestShift > SAMPLES / 2 ? bestShift / SAMPLES - 1 : bestShift / SAMPLES;
  return { offset, error: Math.sqrt(Math.max(0, 2 - 2 * best)) };
}

function sourceOutline(slug: string): Point[] | null {
  const centerline = loadTrackGeometryCenterline(slug, "iracing");
  if (centerline) return centerline;
  const source = trackGeometrySource(slug, "iracing");
  if (!source) return null;
  const [header, ...rows] = readFileSync(resolve(gameCatalogDir(source), "tracks.csv"), "utf8").trim().split(/\r?\n/).map(parseCsvLine);
  const slugColumn = header!.indexOf("commonTrackName");
  const id = rows.find((row) => row[slugColumn] === slug)?.[0];
  return id ? getOrdinalOutline(id, source) : null;
}

const offsets: Record<string, number> = {};
for (const { ordinal, name, variant, commonTrackName: slug } of getAllIRacingTracks()) {
  if (!slug || trackGeometrySource(slug, "iracing") === "iracing") continue;
  const manual = MANUAL_OFFSETS.get(ordinal);
  if (manual !== undefined) {
    offsets[ordinal] = manual;
    continue;
  }
  const target = getIRacingOfficialOutline(ordinal);
  const source = sourceOutline(slug);
  if (!target || !source) {
    if (trackGeometrySource(slug, "iracing")) console.warn(`[iRacing Segment Offsets] No outline to compare: ${ordinal} ${name} ${variant}`);
    continue;
  }
  const { offset, error } = matchStart(target, source);
  if (error > MAX_SHAPE_ERROR) {
    console.warn(`[iRacing Segment Offsets] Shapes differ, left at 0: ${ordinal} ${name} ${variant} (${error.toFixed(3)})`);
    continue;
  }
  if (Math.abs(offset) >= MIN_OFFSET) offsets[ordinal] = Number(offset.toFixed(4));
}

const output = savePackRepositoryFile(OUTPUT_FILE, `${JSON.stringify(offsets, null, 2)}\n`);
console.log(`[iRacing Segment Offsets] Wrote ${Object.keys(offsets).length} offsets to ${output}`);
