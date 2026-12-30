import { resolve } from "node:path";
import { gamePackFile } from "@raceiq/shared/platform/runtime/asset-packs";
import { gameCatalogDir } from "@raceiq/shared/platform/runtime/data-paths";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";

type IRacingTrackMapPitLineKind = "pit-road" | "merge-line";

export interface IRacingTrackMapFile {
  version: number;
  mapUrl: string;
  points: Point[];
  labels: (Point & { text: string })[];
  /** Absent when the pit-road layer could not be fetched. */
  pitLines?: { kind: IRacingTrackMapPitLineKind; points: Point[] }[];
  startFinishAligned?: boolean;
  forwardDirectionKnown?: boolean;
  /** `null` = map publishes no ribbon; absent = ribbon layer not parsed yet. */
  ribbonEdges?: { leftEdge: Point[]; rightEdge: Point[] } | null;
}

const STYLE = ".center-line{fill:none;stroke:#e5e7eb;stroke-width:2;vector-effect:non-scaling-stroke}"
  + ".track-limit.left{fill:none;stroke:#2563eb;stroke-width:1.5;vector-effect:non-scaling-stroke}"
  + ".track-limit.right{fill:none;stroke:#dc2626;stroke-width:1.5;vector-effect:non-scaling-stroke}"
  + ".pit-road{fill:none;stroke:#f59e0b;stroke-width:1.5;vector-effect:non-scaling-stroke}"
  + ".merge-line{fill:none;stroke:#0ea5e9;stroke-width:1.5;vector-effect:non-scaling-stroke}"
  + ".turn-labels{fill:#9ca3af;font:12px sans-serif}";

export function iRacingTrackMapPath(dir: string, ordinal: number): string {
  return resolve(dir, `${ordinal}.track.svg`);
}

/** The outline RaceIQ ships for a track, or null when it has none installed. */
export function bundledIRacingTrackMapFile(ordinal: number): string | null {
  return gamePackFile("iracing", `track-maps/${ordinal}.track.svg`, gameCatalogDir("iracing"));
}

function num(value: number): string {
  return String(Math.round(value * 1e4) / 1e4);
}

function pathData(points: readonly Point[]): string {
  return points.map(({ x, z }, index) => `${index === 0 ? "M" : "L"} ${num(x)} ${num(z)}`).join(" ");
}

function escapeXml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function unescapeXml(text: string): string {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&amp;/g, "&");
}

function viewBox(file: IRacingTrackMapFile): string {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  const extend = ({ x, z }: Point) => {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  };
  file.points.forEach(extend);
  file.labels.forEach(extend);
  file.pitLines?.forEach((line) => line.points.forEach(extend));
  file.ribbonEdges?.leftEdge.forEach(extend);
  file.ribbonEdges?.rightEdge.forEach(extend);
  const margin = Math.max(maxX - minX, maxZ - minZ) * 0.02;
  return [minX - margin, minZ - margin, maxX - minX + margin * 2, maxZ - minZ + margin * 2].map(num).join(" ");
}

/** Encode a parsed official map as a `.track.svg` (x = X, svg y = Z, image space). */
export function serializeIRacingTrackMap(file: IRacingTrackMapFile): string {
  const attributes = [
    `xmlns="http://www.w3.org/2000/svg"`,
    `viewBox="${viewBox(file)}"`,
    `data-version="${file.version}"`,
    `data-map-url="${escapeXml(file.mapUrl)}"`,
    ...(file.startFinishAligned === undefined ? [] : [`data-start-finish-aligned="${file.startFinishAligned}"`]),
    ...(file.forwardDirectionKnown === undefined ? [] : [`data-forward-direction-known="${file.forwardDirectionKnown}"`]),
    ...(file.ribbonEdges === null ? [`data-ribbon-edges="none"`] : []),
  ];
  const lines = [
    `<svg ${attributes.join(" ")}>`,
    `  <style>${STYLE}</style>`,
    `  <path id="center-line" class="center-line" d="${pathData(file.points)}" />`,
  ];
  if (file.ribbonEdges) {
    lines.push(`  <path id="left" class="track-limit left" d="${pathData(file.ribbonEdges.leftEdge)}" />`);
    lines.push(`  <path id="right" class="track-limit right" d="${pathData(file.ribbonEdges.rightEdge)}" />`);
  }
  if (file.pitLines) {
    lines.push(`  <g class="pit-lines">`);
    for (const line of file.pitLines) lines.push(`    <path class="${line.kind}" d="${pathData(line.points)}" />`);
    lines.push(`  </g>`);
  }
  lines.push(`  <g class="turn-labels">`);
  for (const label of file.labels) lines.push(`    <text x="${num(label.x)}" y="${num(label.z)}">${escapeXml(label.text)}</text>`);
  lines.push(`  </g>`, `</svg>`, "");
  return lines.join("\n");
}

function attribute(tag: string, name: string): string | null {
  return tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? null;
}

function parsePathData(d: string): Point[] | null {
  const values = d.match(/-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi)?.map(Number) ?? [];
  if (values.length < 2 || values.length % 2 !== 0 || !values.every(Number.isFinite)) return null;
  const points: Point[] = [];
  for (let index = 0; index < values.length; index += 2) points.push({ x: values[index]!, z: values[index + 1]! });
  return points;
}

export function parseIRacingTrackMap(svg: string): IRacingTrackMapFile | null {
  const root = svg.match(/<svg\b[^>]*>/)?.[0];
  const version = root ? Number(attribute(root, "data-version")) : NaN;
  const mapUrl = root ? attribute(root, "data-map-url") : null;
  if (!root || !Number.isInteger(version) || mapUrl === null) return null;
  const paths = [...svg.matchAll(/<path\b[^>]*\/>/g)].map(([tag]) => ({ className: attribute(tag, "class") ?? "", d: attribute(tag, "d") ?? "" }));
  const pathByClass = (className: string) => {
    const path = paths.find((candidate) => candidate.className === className);
    return path ? parsePathData(path.d) : null;
  };
  const points = pathByClass("center-line");
  if (!points) return null;
  const leftEdge = pathByClass("track-limit left");
  const rightEdge = pathByClass("track-limit right");
  const pitGroup = svg.match(/<g class="pit-lines">([\s\S]*?)<\/g>/)?.[1];
  const pitLines = pitGroup === undefined ? undefined : [...pitGroup.matchAll(/<path\b[^>]*\/>/g)].flatMap(([tag]) => {
    const kind = attribute(tag, "class");
    const linePoints = parsePathData(attribute(tag, "d") ?? "");
    return (kind === "pit-road" || kind === "merge-line") && linePoints ? [{ kind, points: linePoints } as const] : [];
  });
  const labels = [...svg.matchAll(/<text\b([^>]*)>([^<]*)<\/text>/g)].map(([, tag, text]) => ({
    x: Number(attribute(tag!, "x")),
    z: Number(attribute(tag!, "y")),
    text: unescapeXml(text!),
  }));
  if (!labels.every(({ x, z }) => Number.isFinite(x) && Number.isFinite(z))) return null;
  const startFinishAligned = attribute(root, "data-start-finish-aligned");
  const forwardDirectionKnown = attribute(root, "data-forward-direction-known");
  return {
    version,
    mapUrl: unescapeXml(mapUrl),
    points,
    labels,
    ...(pitLines && { pitLines }),
    ...(startFinishAligned !== null && { startFinishAligned: startFinishAligned === "true" }),
    ...(forwardDirectionKnown !== null && { forwardDirectionKnown: forwardDirectionKnown === "true" }),
    ...(leftEdge && rightEdge
      ? { ribbonEdges: { leftEdge, rightEdge } }
      : attribute(root, "data-ribbon-edges") === "none" ? { ribbonEdges: null } : {}),
  };
}
