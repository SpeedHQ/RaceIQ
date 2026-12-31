/**
 * Writes the minimum-curvature racing line for every bundled track, AMS2 layout and AC Evo
 * free-roam route into the SVG that supplies its edges, as a `raceiq-racing-line` path in
 * game coordinates (x = X, y = Z). AC Evo free-roam routes share their map SVG, one path per
 * route tagged with `data-route`. Reruns replace the path in place; nothing else in the SVG changes.
 * Rerun after any boundary data change; the generated-racelines test fails while a corridor's line is missing.
 *
 * Usage: RACEIQ_GAME_PACKS_DIR=<raceiq-game-packs clone> bun run tracks:racelines
 */

import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { minimumCurvatureLine } from "@raceiq/shared/racing/tracks/racing-line";
import { gameAssetsDir } from "@raceiq/shared/platform/runtime/data-paths";
import { packRepositoryPath, savePackRepositoryFile } from "@raceiq/shared/racing/tracks/storage/pack-repository";
import { racingLineCorridors } from "./racing-line-corridors";

const MARGIN = 1.2;
const CLASS_NAME = "raceiq-racing-line";
const STYLE_RULE = `.${CLASS_NAME}{display:none;fill:none;stroke:#a855f7;stroke-width:2;vector-effect:non-scaling-stroke}`;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function withStyleRule(svg: string): string {
  if (svg.includes(STYLE_RULE)) return svg;
  const open = /<style\b[^>]*>/.exec(svg);
  if (open) return `${svg.slice(0, open.index + open[0].length)}${STYLE_RULE}${svg.slice(open.index + open[0].length)}`;
  const root = /<svg\b[^>]*>/.exec(svg);
  if (!root) throw new Error("no <svg> element");
  const end = root.index + root[0].length;
  return `${svg.slice(0, end)}\n<style>${STYLE_RULE}</style>${svg.slice(end)}`;
}

function withLine(svg: string, routeId: string | null, d: string): string {
  const tag = `<path class="${CLASS_NAME}"${routeId === null ? "" : ` data-route="${routeId}"`} d="${d}" />`;
  const existing = new RegExp(`<path\\s+class="${CLASS_NAME}"${routeId === null ? "" : ` data-route="${escapeRegExp(routeId)}"`}\\s+d="[^"]*"\\s*/>`);
  if (existing.test(svg)) return svg.replace(existing, () => tag);
  const close = svg.lastIndexOf("</svg>");
  if (close < 0) throw new Error("no </svg> element");
  const lineStart = svg.lastIndexOf("\n", close - 1) + 1;
  if (svg.slice(lineStart, close).trim() !== "") return `${svg.slice(0, close)}${tag}${svg.slice(close)}`;
  const lastPath = svg.lastIndexOf("<path", close);
  const indent = lastPath < 0 ? "" : /^[ \t]*/.exec(svg.slice(svg.lastIndexOf("\n", lastPath) + 1))![0];
  return `${svg.slice(0, lineStart)}${indent}${tag}\n${svg.slice(lineStart)}`;
}

packRepositoryPath({ kind: "asset", gameId: "", path: "" });
const gameByFile = new Map<string, string>();
const lines = new Map<string, Map<string, { routeId: string | null; d: string }>>();
const counts = new Map<string, number>();
for (const corridor of racingLineCorridors()) {
  if (!corridor.source) throw new Error(`${corridor.gameId}/${corridor.key}: no SVG source for the generated line`);
  const solved = minimumCurvatureLine(corridor.leftEdge, corridor.rightEdge, { margin: MARGIN, closed: corridor.closed });
  const d = solved.points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(6)} ${p.z.toFixed(6)}`).join(" ");
  const { file, routeId } = corridor.source;
  if (!relative(gameAssetsDir(corridor.gameId), file).startsWith("..")) gameByFile.set(file, corridor.gameId);
  const slot = `${routeId ?? ""}`;
  let fileLines = lines.get(file);
  if (!fileLines) lines.set(file, (fileLines = new Map()));
  const earlier = fileLines.get(slot);
  if (earlier && earlier.d !== d) throw new Error(`${corridor.gameId}/${corridor.key}: ${file}${routeId ? ` (${routeId})` : ""} already holds a different generated line`);
  fileLines.set(slot, { routeId, d });
  counts.set(corridor.gameId, (counts.get(corridor.gameId) ?? 0) + 1);
}

let changed = 0;
for (const [file, fileLines] of lines) {
  const original = readFileSync(file, "utf8");
  let svg = withStyleRule(original);
  for (const slot of [...fileLines.keys()].sort()) svg = withLine(svg, fileLines.get(slot)!.routeId, fileLines.get(slot)!.d);
  if (svg === original) continue;
  const gameId = gameByFile.get(file);
  if (!gameId) throw new Error(`${file} belongs to no game that uses it`);
  savePackRepositoryFile({ kind: "asset", gameId, path: relative(gameAssetsDir(gameId), file) }, svg);
  changed++;
}

for (const [gameId, count] of counts) console.log(`${gameId}: ${count} lines`);
console.log(`${[...counts.values()].reduce((a, b) => a + b, 0)} racing lines written, ${changed} SVGs changed`);
