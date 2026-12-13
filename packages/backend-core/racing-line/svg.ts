import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";
import { z } from "zod";
import { PersonalRacingLineSchema, type PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";

type ReadyLine = Extract<PersonalRacingLine, { status: "ready" }>;

const METADATA_ID = "raceiq-racing-line";
const VIEWBOX_PADDING = 10;
const METADATA_PATTERN = new RegExp(`<metadata id="${METADATA_ID}">([\\s\\S]*?)</metadata>`);
const PATH_PATTERN = /<path class="personal-racing-line" d="([^"]*)"/;

const ReadyShellSchema = z.looseObject({ status: z.literal("ready"), line: z.looseObject({}) });

const encode = encodeURIComponent;

/** Location relative to the data dir; this is what the database stores. */
export function racingLineRelativePath(gameId: string, trackId: string, carId: string): string {
  return join("racing-lines", gameId, encode(trackId), `${encode(carId)}.svg`);
}

function absolutePath(relativePath: string): string {
  return join(resolveDataDir(), relativePath);
}

const escapeXml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const unescapeXml = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function pointAtDistance(line: ReadyLine["line"], distance: number): [number, number] | null {
  const { distance: stations, points } = line;
  if (!points.length || stations.length !== points.length) return null;
  if (distance <= stations[0]!) return points[0]!;
  const last = stations.length - 1;
  if (distance >= stations[last]!) return points[last]!;
  let low = 0;
  let high = last;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (stations[mid]! <= distance) low = mid;
    else high = mid;
  }
  const span = stations[high]! - stations[low]!;
  const t = span > 0 ? (distance - stations[low]!) / span : 0;
  const a = points[low]!;
  const b = points[high]!;
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function marker(className: string, point: [number, number] | null): string {
  return point ? `<circle class="${className}" cx="${point[0].toFixed(3)}" cy="${point[1].toFixed(3)}" r="1"/>` : "";
}

function viewBoxOf(points: ReadyLine["line"]["points"]): string {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return [minX - VIEWBOX_PADDING, minY - VIEWBOX_PADDING, maxX - minX + 2 * VIEWBOX_PADDING, maxY - minY + 2 * VIEWBOX_PADDING].map((n) => n.toFixed(3)).join(" ");
}

function lineBody(line: ReadyLine): string[] {
  const d = line.line.points.map(([x, y], index) => `${index === 0 ? "M" : "L"} ${x.toFixed(3)} ${y.toFixed(3)}`).join(" ");
  const markers = line.corners.flatMap((corner) => [
    marker("brake-point", pointAtDistance(line.line, corner.brakeAt)),
    marker("throttle-point", pointAtDistance(line.line, corner.fullThrottleAt)),
  ]);
  return [`<path class="personal-racing-line" d="${d}" fill="none"/>`, ...markers];
}

function renderSvg(line: PersonalRacingLine): string {
  const ready = line.status === "ready" && line.line.points.length > 0 ? line : null;
  const metadata = line.status === "ready" ? { ...line, line: { ...line.line, points: [] } } : line;
  const markup = ready ? lineBody(ready).filter(Boolean).join("\n  ") : "";
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${ready ? viewBoxOf(ready.line.points) : "0 0 1 1"}">`,
    `  <metadata id="${METADATA_ID}">${escapeXml(JSON.stringify(metadata))}</metadata>`,
    markup ? `  ${markup}` : "",
    "</svg>",
  ].filter(Boolean).join("\n") + "\n";
}

export async function writeRacingLineSvg(relativePath: string, line: PersonalRacingLine): Promise<void> {
  const target = absolutePath(relativePath);
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await mkdir(dirname(target), { recursive: true });
  try {
    await writeFile(temp, renderSvg(line));
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

function parsePathPoints(d: string): [number, number][] | null {
  const numbers = d.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi)?.map(Number);
  if (!numbers || numbers.length % 2 !== 0) return null;
  const points: [number, number][] = [];
  for (let i = 0; i < numbers.length; i += 2) points.push([numbers[i]!, numbers[i + 1]!]);
  return points;
}

/** Null for a missing, unreadable or invalid file; callers treat that as a cache miss. */
export async function readRacingLineSvg(relativePath: string): Promise<PersonalRacingLine | null> {
  let text: string;
  try {
    text = await readFile(absolutePath(relativePath), "utf8");
  } catch {
    return null;
  }
  const metadataText = METADATA_PATTERN.exec(text)?.[1];
  if (metadataText === undefined) return null;
  let json: unknown;
  try {
    json = JSON.parse(unescapeXml(metadataText));
  } catch {
    return null;
  }
  const readyShell = ReadyShellSchema.safeParse(json);
  if (readyShell.success) {
    const d = PATH_PATTERN.exec(text)?.[1];
    const points = d === undefined ? null : parsePathPoints(d);
    if (!points) return null;
    json = { ...readyShell.data, line: { ...readyShell.data.line, points } };
  }
  const parsed = PersonalRacingLineSchema.safeParse(json);
  if (!parsed.success) return null;
  if (parsed.data.status === "ready" && parsed.data.line.points.length !== parsed.data.line.distance.length) return null;
  return parsed.data;
}

export async function removeRacingLineSvg(relativePath: string): Promise<void> {
  await rm(absolutePath(relativePath), { force: true });
}
