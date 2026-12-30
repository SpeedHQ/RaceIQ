/**
 * Checks files of a raceiq-game-packs checkout before they are merged. The links between car and track data and files are
 * always checked completely. With `--base`, only files changed since that commit are opened, permanent IDs are compared
 * with it, and `--report` writes a summary plus the pictures before and after the change.
 *
 * Usage: bun packages/tooling-build/src/build/check-game-files.ts --source <pack repository> [--base <commit> --report <dir>]
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { GameIdSchema, KNOWN_GAME_IDS } from "@raceiq/shared/games/ids";
import sharp from "sharp";
import { z } from "zod";
import { checkGameLinks, checkSharedTracks, type FileProblem } from "./check-game-links";
import { checkPermanentIds } from "./check-permanent-ids";

const MB = 1024 * 1024;
/** Largest size per file type. A pack holds hundreds of files, and every user of the game downloads it. */
const MAX_BYTES: Record<string, number> = { ".svg": 2 * MB, ".webp": 3 * MB, ".png": 1 * MB, ".jpg": 1 * MB, ".json": 10 * MB, ".csv": 2 * MB, ".md": 1 * MB };
const MAX_PIXELS_PER_SIDE = 4096;
const RASTER_FORMATS = new Set<string | undefined>(["png", "jpeg", "webp"]);
const MIN_EDGE_POINTS = 10;
const PARALLEL_CHECKS = 8;
const SAFE_PATH = /^[\w-]+(?:[./][\w-]+)*$/;

interface Change {
  path: string;
  kind: "added" | "changed" | "removed";
}

/** README, workflows and settings of the repository are not game files. */
const isGameFile = (path: string) => path.includes("/") && !path.startsWith(".");

function edgePoints(svg: string, side: "left" | "right"): number {
  const path = [...svg.matchAll(/<path\b[^>]*>/g)].map(([tag]) => tag)
    .find((tag) => new RegExp(`\\s(?:id|class)="(?:track-limit )?${side}"`).test(tag));
  const numbers = / d="([^"]*)"/.exec(path ?? "")?.[1]?.match(/-?\d+(?:\.\d+)?/g);
  return (numbers?.length ?? 0) / 2;
}

async function checkPicture(content: Buffer, extension: string): Promise<string | null> {
  try {
    const image = sharp(content, { limitInputPixels: false });
    const { width = 0, height = 0, format } = await image.metadata();
    if (extension === ".svg") {
      if (format !== "svg") return "is not an SVG file";
    } else {
      // Browsers go by the content, and many existing .png files contain WebP.
      if (!RASTER_FORMATS.has(format)) return `contains a ${format} image; use PNG, JPEG or WebP`;
      if (Math.max(width, height) > MAX_PIXELS_PER_SIDE) return `is ${width} x ${height} pixels; at most ${MAX_PIXELS_PER_SIDE} per side are allowed`;
    }
    if (extension === ".svg") await image.resize(64).raw().toBuffer();
    else await image.stats();
    return null;
  } catch (error) {
    return `cannot be opened: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`;
  }
}

function nameOrSizeProblem(source: string, path: string): string | null {
  if (!SAFE_PATH.test(path)) return "has a name with other characters than letters, digits, dots, dashes and underscores";
  const details = lstatSync(join(source, path));
  if (!details.isFile()) return "is not a regular file";
  const extension = extname(path);
  const limit = MAX_BYTES[extension];
  if (!limit) return "is not a picture, track map or data file";
  if (details.size > limit) return `is ${(details.size / MB).toFixed(1)} MB; the limit for ${extension} files is ${limit / MB} MB`;
  return null;
}

function jsonProblem(text: string): string | null {
  try {
    JSON.parse(text);
    return null;
  } catch (error) {
    return `is not valid JSON: ${error instanceof Error ? error.message : String(error)}`;
  }
}

const UNSAFE_SVG = /<(?:[\w-]+:)?(?:script|foreignObject|iframe)\b|[\s"'/]on[a-z]+\s*=|javascript:|<!ENTITY/i;

/** The app inlines track maps into its page, where code in them would run. */
function unsafeSvgProblem(svg: string): string | null {
  const unsafe = UNSAFE_SVG.exec(svg);
  return unsafe && `contains ${unsafe[0].trim()}, which can run code; a map may only draw`;
}

function trackEdgeProblem(svg: string): string | null {
  const missing = (["left", "right"] as const).filter((side) => edgePoints(svg, side) < MIN_EDGE_POINTS);
  return missing.length > 0 ? `has no ${missing.join(" and ")} track edge` : null;
}

async function checkFile(source: string, path: string): Promise<string | null> {
  const refused = nameOrSizeProblem(source, path);
  if (refused) return refused;
  const extension = extname(path);
  const content = readFileSync(join(source, path));
  if (extension === ".json") return jsonProblem(content.toString("utf8"));
  if (extension === ".md" || extension === ".csv") return null;
  const problem = (extension === ".svg" ? unsafeSvgProblem(content.toString("utf8")) : null) ?? await checkPicture(content, extension);
  if (problem || !path.endsWith(".track.svg")) return problem;
  return trackEdgeProblem(content.toString("utf8"));
}

async function checkContents(source: string, paths: string[]): Promise<FileProblem[]> {
  const problems: FileProblem[] = [];
  await Promise.all(Array.from({ length: PARALLEL_CHECKS }, async () => {
    for (let path = paths.pop(); path; path = paths.pop()) {
      const problem = await checkFile(source, path);
      if (problem) problems.push({ path, problem });
    }
  }));
  return problems;
}

/** Problems of the checkout; one with `warning` is a known gap that does not stop a merge. */
async function checkGameFiles(source: string, changes: readonly Change[], base: string | undefined): Promise<FileProblem[]> {
  const present = trackedFiles(source).filter(isGameFile);
  const folders = new Set(present.map((path) => path.slice(0, path.indexOf("/"))));
  const games = KNOWN_GAME_IDS.filter((gameId) => folders.has(gameId));
  const removed = new Set(changes.filter((change) => change.kind === "removed").map((change) => change.path));
  return [
    ...present.filter((path) => !path.startsWith("shared/") && !GameIdSchema.safeParse(path.slice(0, path.indexOf("/"))).success)
      .map((path) => ({ path, problem: `is not in the folder "shared" or of one of the games ${KNOWN_GAME_IDS.join(", ")}` })),
    ...(base ? KNOWN_GAME_IDS.filter((gameId) => !folders.has(gameId) && isInCommit(source, base, gameId)) : [])
      .map((gameId) => ({ path: gameId, problem: "was removed; stored laps need the cars and tracks of this game" })),
    ...games.flatMap((gameId) => checkGameLinks(source, gameId, removed)),
    ...checkSharedTracks(source, games),
    ...games.flatMap((gameId) => checkPermanentIds(source, gameId, base ? (path) => showFile(source, base, path) : null)),
    ...await checkContents(source, changes.filter((change) => change.kind !== "removed" && isGameFile(change.path)).map((change) => change.path)),
  ].sort((a, b) => a.path.localeCompare(b.path));
}

function git(source: string, args: string[]): Buffer {
  const result = Bun.spawnSync(["git", "-C", source, ...args], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.toString().trim()}`);
  return result.stdout;
}

const isInCommit = (source: string, commit: string, path: string) => git(source, ["ls-tree", "--name-only", commit, "--", path]).length > 0;

function showFile(source: string, commit: string, path: string): string | null {
  if (!isInCommit(source, commit, path)) return null;
  return git(source, ["show", `${commit}:${path}`]).toString();
}

function changesSince(source: string, base: string): Change[] {
  const fields = git(source, ["diff", "--name-status", "--no-renames", "-z", base, "HEAD"]).toString().split("\0");
  const changes: Change[] = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    changes.push({ path: fields[index + 1]!, kind: fields[index] === "A" ? "added" : fields[index] === "D" ? "removed" : "changed" });
  }
  return changes;
}

/** Includes new files that are not committed yet. */
const trackedFiles = (source: string): string[] =>
  git(source, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).toString().split("\0").filter((path) => path && existsSync(join(source, path)));

const allFiles = (source: string): Change[] => trackedFiles(source).map((path) => ({ path, kind: "changed" }));

const escapeHtml = (text: string) => Bun.escapeHTML(text.replace(/[\r\n|`]/g, " "));

function problemTable(title: string, problems: readonly FileProblem[]): string[] {
  if (problems.length === 0) return title === "Problems" ? ["No problems found.", ""] : [];
  const rows = problems.map(({ path, problem }) => `| ${escapeHtml(path)} | ${escapeHtml(problem)} |`);
  return [`<details${title === "Problems" ? " open" : ""}><summary>${title}: ${problems.length}</summary>`, "", "| File | Problem |", "|---|---|", ...rows, "", "</details>", ""];
}

function writeReport(source: string, base: string, changes: readonly Change[], problems: readonly FileProblem[], dir: string): void {
  const rows: string[] = [];
  const save = (folder: string, path: string, content: Buffer) => {
    const target = join(dir, folder, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
    return `<img src="${folder}/${path}" loading="lazy" alt="">`;
  };
  mkdirSync(dir, { recursive: true });
  for (const { path, kind } of changes) {
    if (!isGameFile(path) || !SAFE_PATH.test(path) || !/\.(?:svg|webp|png|jpg)$/.test(path)) continue;
    const before = kind === "added" ? "" : save("before", path, git(source, ["show", `${base}:${path}`]));
    const after = kind === "removed" || !lstatSync(join(source, path)).isFile() ? "" : save("after", path, readFileSync(join(source, path)));
    rows.push(`<tr><td>${path}<br>${kind}</td><td>${before}</td><td>${after}</td></tr>`);
  }
  writeFileSync(join(dir, "index.html"), `<!doctype html><meta charset="utf-8"><title>Changed pictures</title>
<style>body{font:14px system-ui;background:#ddd}img{max-width:45vw;max-height:70vh}td{vertical-align:top;padding:8px}</style>
<table><tr><th>File</th><th>Before</th><th>After</th></tr>
${rows.join("\n")}
</table>
`);
  const count = (kind: Change["kind"]) => changes.filter((change) => change.kind === kind && isGameFile(change.path)).length;
  writeFileSync(join(dir, "summary.md"), [
    "## Game files", "",
    `${count("added")} added, ${count("changed")} changed, ${count("removed")} removed.`, "",
    ...problemTable("Problems", problems.filter(({ warning }) => !warning)),
    ...problemTable("Known gaps", problems.filter(({ warning }) => warning)),
  ].join("\n"));
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { source: { type: "string" }, base: { type: "string" }, report: { type: "string" } } });
  if (!values.source || Boolean(values.base) !== Boolean(values.report)) throw new Error("Usage: check-game-files.ts --source <pack repository> [--base <commit> --report <dir>]");
  const source = resolve(values.source);
  const changes = values.base ? changesSince(source, values.base) : allFiles(source);
  const problems = await checkGameFiles(source, changes, values.base);
  const failures = problems.filter(({ warning }) => !warning);
  if (values.base && values.report) writeReport(source, values.base, changes, problems, resolve(values.report));
  for (const { path, problem } of failures) console.error(`${JSON.stringify(path)} ${problem.replaceAll("\n", " ")}`);
  console.log(`Checked ${changes.filter((change) => isGameFile(change.path)).length} game files, found ${failures.length} problems and ${problems.length - failures.length} known gaps.`);
  if (failures.length > 0) process.exitCode = 1;
}
