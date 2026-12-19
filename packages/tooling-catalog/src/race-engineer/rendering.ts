import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import { GAME_CALLOUTS } from "@raceiq/live-engineer-core/callouts/games";
import { buildMatrix, type CalloutMatrix, type MatrixCell, type MatrixEvent, type TelemetryCatalogView } from "@raceiq/live-engineer-core/callouts/matrix";
import { CALLOUTS, type CalloutEventId } from "@raceiq/live-engineer-core/callouts/types";
import { ROOT_DIR } from "../root";

const MATRIX_JSON_PATH = join(ROOT_DIR, "packages/live-engineer-core/src/callouts/generated/race-engineer-catalog.generated.json");
const COVERAGE_DOC_PATH = join(ROOT_DIR, "docs/reference/race-engineer-coverage.md");
const TELEMETRY_CATALOG_PATH = join(ROOT_DIR, "packages/shared/telemetry/catalog/generated/telemetry-catalog.generated.json");
const BASELINES_DIR = join(ROOT_DIR, "apps/backend/test/live-engineer/callout-baselines");

const GAME_LABELS: Record<GameId, string> = {
  "fm-2023": "Forza",
  "f1-2025": "F1 25",
  acc: "ACC",
  "ac-evo": "AC Evo",
  iracing: "iRacing",
  lmu: "LMU",
  ams2: "AMS2",
  gt7: "GT7",
};

type BaselineRow = readonly [number, string, string, unknown];

const escapeCell = (text: string): string => text.replaceAll("|", "\\|").replaceAll("\n", " ");

const nonSupportedVariants = (cell: Extract<MatrixCell, { variants: unknown }>): string[] =>
  Object.entries(cell.variants).filter(([, variant]) => variant.status !== "supported").map(([name]) => name);

const allSilent = (event: CalloutEventId, cell: Extract<MatrixCell, { variants: unknown }>): boolean =>
  Object.keys(cell.variants).every((name) => !(CALLOUTS[event].variants as Record<string, { spoken: boolean }>)[name]!.spoken);

function renderCell(event: MatrixEvent, cell: MatrixCell): string {
  if (cell.status === "not-built") return `⛔ ${cell.reasonCode}: ${cell.why}`;
  if (cell.status === "no-data") return `❌ ${cell.missing.map((id) => `\`${id}\``).join(", ")}`;
  if (cell.status === "partial") return `🟡 missing ${nonSupportedVariants(cell).map((name) => `\`${name}\``).join(", ")}`;
  return allSilent(event.id as CalloutEventId, cell) ? "🔇 not spoken" : "✅";
}

function renderVariantCell(variant: MatrixCell extends infer C ? (C extends { variants: infer V } ? V[keyof V] : never) : never): string {
  if (variant.status === "supported") return variant.spoken ? "✅" : "🔇";
  if (variant.status === "no-data") return `❌ ${variant.missing.map((id) => `\`${id}\``).join(", ")}`;
  return `⛔ ${variant.reasonCode}: ${variant.why}`;
}

function renderSection(title: string, events: readonly MatrixEvent[]): string[] {
  const header = ["Event", "Family", ...KNOWN_GAME_IDS.map((game) => GAME_LABELS[game])];
  const lines = [`## ${title}`, "", `| ${header.join(" | ")} |`, `|${header.map(() => "---").join("|")}|`];
  for (const event of events) {
    const cells = KNOWN_GAME_IDS.map((game) => escapeCell(renderCell(event, event.games[game]!)));
    lines.push(`| \`${event.id}\` | ${event.family} | ${cells.join(" | ")} |`);
  }
  lines.push("", "<details><summary>Per-variant detail</summary>", "");
  for (const event of events) {
    const variantNames = Object.keys(CALLOUTS[event.id as CalloutEventId].variants);
    const supportedGames = KNOWN_GAME_IDS.filter((game) => "variants" in event.games[game]!);
    if (supportedGames.length === 0) continue;
    lines.push(`### \`${event.id}\``, "", `| Variant | ${supportedGames.map((game) => GAME_LABELS[game]).join(" | ")} |`, `|---|${supportedGames.map(() => "---").join("|")}|`);
    for (const name of variantNames) {
      const cells = supportedGames.map((game) => {
        const cell = event.games[game] as Extract<MatrixCell, { variants: unknown }>;
        return escapeCell(renderVariantCell(cell.variants[name]!));
      });
      lines.push(`| \`${name}\` | ${cells.join(" | ")} |`);
    }
    lines.push("");
  }
  lines.push("</details>", "");
  return lines;
}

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

function renderCoverageDoc(matrix: CalloutMatrix, unexercised: readonly string[]): string {
  const player = matrix.events.filter((event) => event.group !== "opponents");
  const opponents = matrix.events.filter((event) => event.group === "opponents");
  const lines = [
    "# Race Engineer coverage",
    "",
    "<!-- Generated by `bun run race-engineer:catalog`. Do not edit. -->",
    "",
    "Generated from the callout registry in `packages/live-engineer-core/src/callouts/` (`GAME_CALLOUTS`) and the telemetry catalog. Every cell's text comes from the registry. It is not derived from `RACE_ENGINEER_COVERAGE`, which tracks CrewChief reference parity.",
    "",
    "Legend: ✅ supported · 🟡 partial, with the variants that are not supported · 🔇 supported but not spoken · ❌ no data, with the missing telemetry ids · ⛔ not built, with the reason.",
    "",
    ...renderSection("Player events", player),
    ...renderSection("Opponent events", opponents),
    "## Events no replay recording exercises",
    "",
    "Events whose family and variant never appear in `apps/backend/test/live-engineer/callout-baselines/replay-*.json`.",
    "",
    ...unexercised.map((id) => `- \`${id}\``),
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
