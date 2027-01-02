import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import { policyFor } from "@raceiq/live-engineer-core/race-engineer/policy";
import { GAME_CALLOUTS } from "@raceiq/live-engineer-core/race-events/games";
import { buildMatrix, type CalloutMatrix, type MatrixCell, type MatrixEvent, type TelemetryCatalogView } from "@raceiq/live-engineer-core/race-events/matrix";
import { SOURCE_IDS } from "@raceiq/live-engineer-core/race-events/sources";
import { defaultFeatureFlags, isLiveEngineerEnabled } from "@raceiq/shared/platform/runtime/release-feature-flags";
import { CALLOUTS, type CalloutEventId, type RaceEventKey } from "@raceiq/live-engineer-core/race-events/types";
import { ROOT_DIR } from "../root";

const MATRIX_JSON_PATH = join(ROOT_DIR, "packages/live-engineer-core/src/race-events/generated/race-engineer-catalog.generated.json");
const COVERAGE_DOC_PATH = join(ROOT_DIR, "docs/reference/race-engineer-coverage.html");
const TELEMETRY_CATALOG_PATH = join(ROOT_DIR, "packages/shared/telemetry/catalog/generated/telemetry-catalog.generated.json");
const BASELINES_DIR = join(ROOT_DIR, "packages/live-engineer-replay-tests/test/callout-baselines");

const GAME_LABELS: Record<GameId, string> = {
  "fm-2023": "Forza",
  "f1-2025": "F1 25",
  acc: "ACC",
  "ac-evo": "AC Evo",
  iracing: "iRacing",
  lmu: "LMU",
  ams2: "AMS2",
  gt7: "GT7",
  raceroom: "RaceRoom",
};

type BaselineRow = readonly [number, string, string, unknown];

const escapeHtml = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\"", "&quot;");

const inline = (text: string): string => escapeHtml(text).replace(/`([^`]+)`/g, "<code>$1</code>");

const CELL_CLASSES: readonly (readonly [string, string])[] = [["✅", "ok"], ["🟡", "partial"], ["🔇", "silent"], ["❌", "no-data"], ["➖", "n-a"]];

const cellClass = (text: string): string => CELL_CLASSES.find(([prefix]) => text.startsWith(prefix))?.[1] ?? "not-built";

const td = (text: string): string => `<td class="${cellClass(text)}">${inline(text)}</td>`;

const nonSupportedVariants = (cell: Extract<MatrixCell, { variants: unknown }>): string[] =>
  Object.entries(cell.variants).filter(([, variant]) => variant.status !== "supported").map(([name]) => name);

const isSpoken = (game: GameId, variant: string): boolean => policyFor(game).rules[variant as RaceEventKey].speak;

const allSilent = (game: GameId, cell: Extract<MatrixCell, { variants: unknown }>): boolean =>
  Object.keys(cell.variants).every((name) => !isSpoken(game, name));

const missingText = (missing: readonly string[]): string => `❌ ${missing.map((id) => `\`${id}\``).join(", ")}`;

const notBuiltText = (cell: { reasonCode: string; why: string }): string =>
  cell.reasonCode === "not-applicable" ? `➖ ${cell.why}` : `⛔ ${cell.reasonCode}: ${cell.why}`;

function renderCell(game: GameId, cell: MatrixCell): string {
  if (cell.status === "not-built") return notBuiltText(cell);
  if (cell.status === "no-data") return missingText(cell.missing);
  if (cell.status === "partial") return `🟡 missing ${nonSupportedVariants(cell).map((name) => `\`${name}\``).join(", ")}`;
  return allSilent(game, cell) ? "🔇 not spoken" : "✅";
}

function renderVariantCell(game: GameId, name: string, variant: MatrixCell extends infer C ? (C extends { variants: infer V } ? V[keyof V] : never) : never): string {
  if (variant.status === "supported") return isSpoken(game, name) ? "✅" : "🔇";
  return variant.status === "no-data" ? missingText(variant.missing) : notBuiltText(variant);
}

const thead = (labels: readonly string[]): string => `<thead><tr>${labels.map((label) => `<th>${escapeHtml(label)}</th>`).join("")}</tr></thead>`;

function renderSection(title: string, events: readonly MatrixEvent[]): string[] {
  const header = ["Event", "What it does", "Family", ...KNOWN_GAME_IDS.map((game) => GAME_LABELS[game])];
  const lines = [`<h2>${escapeHtml(title)}</h2>`, "<table>", thead(header), "<tbody>"];
  for (const event of events) {
    const cells = KNOWN_GAME_IDS.map((game) => td(renderCell(game, event.games[game]!)));
    lines.push(`<tr data-event="${escapeHtml(event.id)}"><th><code>${escapeHtml(event.id)}</code></th><td class="description">${escapeHtml(event.description)}</td><td>${escapeHtml(event.family)}</td>${cells.join("")}</tr>`);
  }
  lines.push("</tbody></table>", "<details><summary>Per-variant detail</summary>");
  for (const event of events) {
    const variantNames = Object.keys(CALLOUTS[event.id as CalloutEventId].variants);
    const supportedGames = KNOWN_GAME_IDS.filter((game) => "variants" in event.games[game]!);
    if (supportedGames.length === 0) continue;
    lines.push(`<h3><code>${escapeHtml(event.id)}</code></h3>`, `<p>${escapeHtml(event.description)}</p>`, "<table>", thead(["Variant", ...supportedGames.map((game) => GAME_LABELS[game])]), "<tbody>");
    for (const name of variantNames) {
      const cells = supportedGames.map((game) => {
        const cell = event.games[game] as Extract<MatrixCell, { variants: unknown }>;
        return td(renderVariantCell(game, name, cell.variants[name]!));
      });
      lines.push(`<tr><th><code>${escapeHtml(name)}</code></th>${cells.join("")}</tr>`);
    }
    lines.push("</tbody></table>");
  }
  lines.push("</details>");
  return lines;
}

const STYLE = `
:root { color-scheme: light dark; --border: #8884; --head: Canvas; }
body { font: 14px/1.45 system-ui, sans-serif; margin: 1.5rem; }
code { font: 12px ui-monospace, monospace; }
table { border-collapse: separate; border-spacing: 0; border-top: 1px solid var(--border); border-left: 1px solid var(--border); margin-bottom: 1rem; }
th, td { border-bottom: 1px solid var(--border); border-right: 1px solid var(--border); padding: 4px 8px; vertical-align: top; text-align: left; }
thead th { position: sticky; top: 0; z-index: 2; background: var(--head); white-space: nowrap; }
tbody th { position: sticky; left: 0; z-index: 1; background: var(--head); white-space: nowrap; }
thead th:first-child { left: 0; z-index: 3; }
td { min-width: 7rem; max-width: 18rem; }
td.description { min-width: 16rem; }
td.ok { background: #2a2a; } td.partial { background: #da22; } td.silent { background: #48c2; }
td.no-data { background: #d442; } td.not-built { background: #8882; } td.n-a { color: GrayText; }
`.trim();

async function readExercisedFamilyVariants(): Promise<Set<string>> {
  const files = (await readdir(BASELINES_DIR)).filter((name) => /^replay-.*\.json$/.test(name)).sort();
  const exercised = new Set<string>();
  for (const file of files) {
    const recording = JSON.parse(await readFile(join(BASELINES_DIR, file), "utf8")) as { events: readonly BaselineRow[] };
    for (const [, family, variant] of recording.events) exercised.add(`${family}/${variant}`);
  }
  return exercised;
}

function unexercisedEvents(matrix: CalloutMatrix, exercised: ReadonlySet<string>): string[] {
  return matrix.events
    .filter((event) => !Object.keys(CALLOUTS[event.id as CalloutEventId].variants).some((variant) => exercised.has(`${event.family}/${variant}`)))
    .map((event) => event.id);
}

const gameList = (games: readonly GameId[]): string => games.map((game) => `\`${game}\``).join(", ");

function renderAvailability(): string[] {
  const disabled = KNOWN_GAME_IDS.filter((game) => !isLiveEngineerEnabled(defaultFeatureFlags(true), game));
  const readsScreen = (source: "gap-trend" | "screen-standings") => KNOWN_GAME_IDS.filter((game) => SOURCE_IDS[source][game]?.length === 0);
  return [
    `Race Engineer is off in the app for ${gameList(disabled)}. Their columns show what the detectors can do, not what a driver hears.`,
    `Calls that use the gap trend work only while screen reading is on in ${gameList(readsScreen("gap-trend"))}. Penalty calls from the standings need it in ${gameList(readsScreen("screen-standings"))}, and so does fuel to finish in \`fm-2023\`, which sends no race length.`,
  ].map((text) => `<p>${inline(text)}</p>`);
}

function renderCoverageDoc(matrix: CalloutMatrix, unexercised: readonly string[]): string {
  const player = matrix.events.filter((event) => event.group !== "opponents");
  const opponents = matrix.events.filter((event) => event.group === "opponents");
  const lines = [
    "<!doctype html>",
    "<!-- Generated by `bun run race-engineer:catalog`. Do not edit. -->",
    `<html lang="en"><head><meta charset="utf-8"><title>Race Engineer coverage</title><style>${STYLE}</style></head><body>`,
    "<h1>Race Engineer coverage</h1>",
    `<p>${inline("Generated from the race event detectors in `packages/live-engineer-core/src/race-events/` (`GAME_CALLOUTS`), the Race Engineer policy in `packages/live-engineer-core/src/race-engineer/policy/` and the telemetry catalog. Every cell's text comes from those sources. It is not derived from `RACE_ENGINEER_COVERAGE`, which tracks semantic availability by game.")}</p>`,
    `<p>${inline("Legend: ✅ supported · 🟡 partial, with the variants that are not supported · 🔇 supported but not spoken · ❌ no data, with the missing telemetry ids · ⛔ not built, with the reason · ➖ does not apply to this game.")}</p>`,
    ...renderAvailability(),
    ...renderSection("Player events", player),
    ...renderSection("Opponent events", opponents),
    "<h2>Events no replay recording exercises</h2>",
    `<p>${inline("Events whose family and variant never appear in `packages/live-engineer-replay-tests/test/callout-baselines/replay-*.json`.")}</p>`,
    `<ul>${unexercised.map((id) => `<li><code>${escapeHtml(id)}</code></li>`).join("")}</ul>`,
    "</body></html>",
    "",
  ];
  return lines.join("\n");
}

export async function buildRaceEngineerArtifacts(): Promise<Map<string, string>> {
  const telemetryCatalog = JSON.parse(await readFile(TELEMETRY_CATALOG_PATH, "utf8")) as TelemetryCatalogView;
  const matrix = buildMatrix(GAME_CALLOUTS, telemetryCatalog);
  const unexercised = unexercisedEvents(matrix, await readExercisedFamilyVariants());
  return new Map([
    [MATRIX_JSON_PATH, `${JSON.stringify(matrix, null, 2)}\n`],
    [COVERAGE_DOC_PATH, renderCoverageDoc(matrix, unexercised)],
  ]);
}

const normalizeLineEndings = (text: string): string => text.replaceAll("\r\n", "\n");

export async function findStaleArtifacts(artifacts: ReadonlyMap<string, string>): Promise<string[]> {
  const stale: string[] = [];
  for (const [path, content] of artifacts) {
    const actual = await readFile(path, "utf8").catch(() => null);
    if (actual === null || normalizeLineEndings(actual) !== content) stale.push(path);
  }
  return stale;
}
