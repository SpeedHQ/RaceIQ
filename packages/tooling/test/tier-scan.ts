import { parse } from "@babel/parser";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { posix, resolve } from "node:path";
import { createFixtureNeeds, loadWorkspaces, resolveFile, resolveWorkspaceSpecifier, SOURCE_EXTENSIONS, workspaceOf, type FixtureNeeds, type Workspace } from "@raceiq/test-support/data/fixture-needs";
import { listTestFiles } from "./list-test-files";
import { discoverTestOwners, readSuiteFiles, SUITES } from "./owners";

export const COLUMNS = ["file", "current_suite", "target_tier", "lane", "target_owner", "median_seconds", "reason", "verdict", "fault", "caught_by"] as const;
export type LedgerRow = Record<(typeof COLUMNS)[number], string>;

type Signal = "database" | "process" | "server" | "socket" | "recording" | "file-writing" | "real-timer" | "mock.module";

export interface ScanResult {
  file: string;
  suite: string;
  tier: string;
  lane: string;
  owner: string;
  /** Each signal with the files that show it. */
  signals: Map<Signal, Set<string>>;
}

interface Walk {
  pending: string[];
  seen: Set<string>;
  /** Product files used, counted per workspace. */
  products: Map<string, number>;
  add: (signal: Signal, source: string) => void;
}

interface Node {
  type: string;
  [key: string]: unknown;
}


const TEST_SIDE = /(^|\/)(tests?|test-support|test-fixtures)\//;
const RECORDING_HELPER = /(^|\/)(recordings?|recording-fixture(-frames)?|fixture-frames|dump-source-frames)(\/|\.tsx?$)/;
const RECORDING_FIXTURE = /\.(riqdump|bin|capture|ibt|ld|duckdb)(\.gz)?(\.part\d+)?$/;
const GENERIC_PACKAGES = new Set(["@raceiq/test-support", "@raceiq/test-fixtures"]);

const MODULE_SIGNALS: Record<string, Signal> = {
  "bun:sqlite": "database",
  libsql: "database",
  "@libsql/client": "database",
  "@libsql/client/sqlite3": "database",
  "@duckdb/node-api": "database",
  "node:child_process": "process",
  child_process: "process",
  "node:http": "server",
  "node:https": "server",
  "node:net": "socket",
  "node:dgram": "socket",
  "node:timers/promises": "real-timer",
};

const BUN_SIGNALS: Record<string, Signal> = {
  serve: "server",
  listen: "socket",
  connect: "socket",
  udpSocket: "socket",
  spawn: "process",
  spawnSync: "process",
  $: "process",
  sleep: "real-timer",
  sleepSync: "real-timer",
  write: "file-writing",
};

/** Product helpers that reach storage on every call. */
const PRODUCT_CALLS: Record<string, Signal> = {
  saveSettings: "file-writing",
  getChatMemory: "database",
  saveChatMessages: "database",
  saveAssistantChatMessage: "database",
};

const FETCH_STUB = /globalThis\.fetch\s*=|spyOn\(globalThis, "fetch"\)/;

const FILE_WRITERS = /^(appendFile|copyFile|cp|createWriteStream|link|mkdir|mkdtemp|rename|rm|symlink|truncate|unlink|utimes|writeFile)(Sync)?$/;

function isNode(value: unknown): value is Node {
  return typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";
}

function visit(node: Node, inspect: (node: Node) => void): void {
  inspect(node);
  for (const value of Object.values(node)) {
    for (const child of Array.isArray(value) ? value : [value]) if (isNode(child)) visit(child, inspect);
  }
}

function nameOf(value: unknown): string | undefined {
  if (!isNode(value)) return undefined;
  if (value.type === "Identifier") return value.name as string;
  if (value.type === "StringLiteral") return value.value as string;
  return undefined;
}

function memberOf(value: unknown): { object?: string; property?: string } | undefined {
  if (!isNode(value) || value.type !== "MemberExpression") return undefined;
  return { object: nameOf(value.object), property: nameOf(value.property) };
}

function namedSignal(node: Node, name: string, isMember: boolean): Signal | undefined {
  if (name === "setTimeout" || name === "setInterval") return "real-timer";
  if (node.type === "NewExpression" && name === "Worker") return "process";
  if (isMember) return undefined;
  return name === "fetch" ? "socket" : PRODUCT_CALLS[name];
}

function callSignal(node: Node): Signal | undefined {
  const callee = node.type === "TaggedTemplateExpression" ? node.tag : node.callee;
  const member = memberOf(callee);
  const name = member?.property ?? nameOf(callee);
  if (member?.object === "mock" && name === "module") return "mock.module";
  return name ? namedSignal(node, name, member !== undefined) : undefined;
}

function writesFile(node: Node): boolean {
  const name = memberOf(node.callee)?.property ?? nameOf(node.callee);
  return name !== undefined && FILE_WRITERS.test(name);
}

function isZeroDelay(node: Node): boolean {
  const delay = (node.arguments as unknown[])[1];
  return !isNode(delay) || (delay.type === "NumericLiteral" && delay.value === 0);
}

const transpilers = { ts: new Bun.Transpiler({ loader: "ts", target: "bun" }), tsx: new Bun.Transpiler({ loader: "tsx", target: "bun" }) };

/** Type-only imports are left out, so a type from a database package is no signal. */
function runtimeImports(source: string, loader: "ts" | "tsx"): string[] {
  return transpilers[loader].scanImports(source.replace(/^#!.*/, "")).map(({ path }) => path);
}

function bunSignalOf(member: ReturnType<typeof memberOf>): Signal | undefined {
  return member?.object === "Bun" && member.property ? BUN_SIGNALS[member.property] : undefined;
}

function isHarmless(node: Node, signal: Signal, stubsFetch: boolean): boolean {
  return (signal === "real-timer" && isZeroDelay(node)) || (signal === "socket" && stubsFetch);
}

function addCallSignals(node: Node, signals: Set<Signal>, stubsFetch: boolean, usesFiles: boolean): void {
  if (!["CallExpression", "NewExpression", "TaggedTemplateExpression"].includes(node.type)) return;
  const signal = callSignal(node);
  if (signal && !isHarmless(node, signal, stubsFetch)) signals.add(signal);
  if (usesFiles && writesFile(node)) signals.add("file-writing");
}

export function sourceSignals(source: string, loader: "ts" | "tsx"): Set<Signal> {
  const imports = runtimeImports(source, loader);
  const signals = new Set<Signal>(imports.flatMap((path) => MODULE_SIGNALS[path] ?? []));
  const usesFiles = imports.some((path) => /^(node:)?fs(\/promises)?$/.test(path));
  const ast = parse(source, { sourceType: "module", errorRecovery: true, plugins: loader === "tsx" ? ["typescript", "jsx"] : ["typescript"] });
  const stubsFetch = FETCH_STUB.test(source);
  let fakeTimers = false;
  visit(ast.program as unknown as Node, (node) => {
    const member = memberOf(node);
    if (member?.property === "useFakeTimers") fakeTimers = true;
    const bunSignal = bunSignalOf(member);
    if (bunSignal) signals.add(bunSignal);
    addCallSignals(node, signals, stubsFetch, usesFiles);
  });
  if (fakeTimers) signals.delete("real-timer");
  return signals;
}

class TierScanner {
  private readonly workspaces: Workspace[];
  private readonly suites = new Map<string, string>();
  private readonly names: Map<string, string>;
  private readonly targets = new Map<string, string[]>();
  private readonly signals = new Map<string, Set<Signal>>();
  private readonly fixtureNeeds: (files: Iterable<string>) => FixtureNeeds;

  constructor(private readonly root: string) {
    this.workspaces = loadWorkspaces(root);
    this.names = new Map(this.workspaces.map(({ dir, name }) => [dir, name]));
    this.fixtureNeeds = createFixtureNeeds(root);
    for (const owner of discoverTestOwners(root, { includeDisabled: true })) {
      for (const suite of SUITES) for (const file of readSuiteFiles(root, owner, suite)) this.suites.set(file, suite);
    }
  }

  scan(file: string): ScanResult {
    const signals = new Map<Signal, Set<string>>();
    const walk: Walk = {
      pending: [file],
      seen: new Set([file]),
      products: new Map(),
      add: (signal, source) => signals.set(signal, (signals.get(signal) ?? new Set()).add(source)),
    };
    for (let current = walk.pending.pop(); current; current = walk.pending.pop()) {
      for (const signal of this.signalsOf(current)) walk.add(signal, current);
      for (const target of this.targetsOf(current)) this.follow(target, walk);
    }
    for (const fixture of this.fixtureNeeds([file]).needed) if (RECORDING_FIXTURE.test(fixture)) walk.add("recording", fixture);
    return { file, ...this.suggest(file, signals), owner: this.suggestOwner(file, walk.products), signals };
  }

  /** Test-side files are walked further; product files only count towards the owner. */
  private follow(target: string, walk: Walk): void {
    if (!TEST_SIDE.test(target)) return this.useProduct(target, walk);
    if (RECORDING_HELPER.test(target)) walk.add("recording", target);
    if (!walk.seen.has(target)) walk.pending.push(target);
    walk.seen.add(target);
  }

  private useProduct(target: string, { products, add }: Walk): void {
    const workspace = this.packageOf(target);
    if (workspace) products.set(workspace, (products.get(workspace) ?? 0) + 1);
    if (this.opensDatabase(target)) add("database", target);
  }

  private suggest(file: string, signals: Map<Signal, Set<string>>): Pick<ScanResult, "suite" | "tier" | "lane"> {
    if (/\.spec\.tsx?$/.test(file)) return { suite: "spec", tier: "integration", lane: "browser" };
    const suite = this.suites.get(file) ?? "";
    if (suite === "recording") return { suite, tier: "integration", lane: "recording" };
    if (signals.size === 0) return { suite, tier: "unit", lane: "" };
    return { suite, tier: "integration", lane: "core" };
  }

  private suggestOwner(file: string, products: Map<string, number>): string {
    const current = this.packageOf(file);
    const used = [...products].filter(([name]) => !GENERIC_PACKAGES.has(name));
    if (current && (current !== "@raceiq/backend" || used.length === 0 || products.has(current))) return current;
    used.sort(([nameA, countA], [nameB, countB]) => countB - countA || (nameA < nameB ? -1 : 1));
    return used[0]?.[0] ?? current ?? "";
  }

  private packageOf(file: string): string | undefined {
    const directory = workspaceOf(this.workspaces, file);
    return directory && this.names.get(directory);
  }

  /** Only product modules that import the client themselves count; deeper paths rarely mean the test uses it. */
  private opensDatabase(target: string): boolean {
    const client = "packages/db/index.ts";
    return target === client || this.targetsOf(target).includes(client);
  }

  private signalsOf(file: string): Set<Signal> {
    const known = this.signals.get(file);
    if (known) return known;
    const signals = SOURCE_EXTENSIONS.test(file) ? sourceSignals(this.read(file), loaderOf(file)) : new Set<Signal>();
    this.signals.set(file, signals);
    return signals;
  }

  private targetsOf(file: string): string[] {
    const known = this.targets.get(file);
    if (known) return known;
    const imports = SOURCE_EXTENSIONS.test(file) ? runtimeImports(this.read(file), loaderOf(file)) : [];
    const targets = imports.flatMap((specifier) => {
      if (specifier.startsWith(".")) return resolveFile(this.root, posix.normalize(posix.join(posix.dirname(file), specifier))) ?? [];
      return resolveWorkspaceSpecifier(this.root, this.workspaces, specifier) ?? [];
    });
    this.targets.set(file, targets);
    return targets;
  }

  private read(file: string): string {
    return readFileSync(resolve(this.root, file), "utf8");
  }
}

function loaderOf(file: string): "ts" | "tsx" {
  return file.endsWith(".tsx") ? "tsx" : "ts";
}

export function scanTiers(root: string, files = trackedTestFiles(root)): ScanResult[] {
  const scanner = new TierScanner(root);
  return files.map((file) => {
    try {
      return scanner.scan(file);
    } catch (error) {
      throw new Error(`Cannot scan ${file}`, { cause: error });
    }
  });
}

function trackedTestFiles(root: string): string[] {
  return listTestFiles(root).filter((file) => existsSync(resolve(root, file)));
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  for (const match of text.matchAll(/("(?:[^"]|"")*"|[^",\r\n]*)(,|\r?\n|$)/g)) {
    const [whole, field, end] = match;
    if (whole === "" && row.length === 0) break;
    row.push(field!.startsWith("\"") ? field!.slice(1, -1).replaceAll("\"\"", "\"") : field!);
    if (end === ",") continue;
    rows.push(row);
    row = [];
  }
  return rows;
}

export function formatCsv(rows: string[][]): string {
  const quote = (field: string) => /[",\r\n]/.test(field) ? `"${field.replaceAll("\"", "\"\"")}"` : field;
  return `${rows.map((row) => row.map(quote).join(",")).join("\n")}\n`;
}

export function readLedger(text: string): LedgerRow[] {
  const [header, ...rows] = parseCsv(text);
  if (header?.join() !== COLUMNS.join()) throw new Error(`The ledger must start with the columns ${COLUMNS.join()}`);
  return rows.map((row, index) => {
    if (row.length !== COLUMNS.length) throw new Error(`Ledger row ${index + 2}: expected ${COLUMNS.length} fields, found ${row.length}`);
    return Object.fromEntries(COLUMNS.map((column, position) => [column, row[position]!])) as LedgerRow;
  });
}

/** Keeps what people wrote, refreshes `current_suite`, and leaves `reason` empty for a person to fill. */
export function mergeLedger(existing: LedgerRow[], scanned: ScanResult[]): LedgerRow[] {
  const previous = new Map<string, LedgerRow>();
  for (const row of existing) {
    if (previous.has(row.file)) throw new Error(`${row.file}: more than one ledger row`);
    previous.set(row.file, row);
  }
  return scanned.map(({ file, suite, tier, lane, owner }) => ({
    ...(previous.get(file) ?? { target_tier: tier, lane, target_owner: owner, median_seconds: "", reason: "", verdict: "", fault: "", caught_by: "" }),
    file,
    current_suite: suite,
  })).sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
}

function describe(result: ScanResult): string {
  const signals = [...result.signals].map(([signal, files]) => `${signal}: ${[...files].join(" ")}`).join("; ");
  return [result.file, result.suite, result.tier, result.lane, result.owner, signals].join("\t");
}

function writeLedger(path: string, results: ScanResult[]): void {
  const existing = existsSync(path) ? readLedger(readFileSync(path, "utf8")) : [];
  const rows = mergeLedger(existing, results);
  writeFileSync(path, formatCsv([[...COLUMNS], ...rows.map((row) => COLUMNS.map((column) => row[column]))]));
  const known = new Set(existing.map(({ file }) => file));
  const files = new Set(rows.map(({ file }) => file));
  console.log(`${rows.length} rows: ${rows.filter(({ file }) => !known.has(file)).length} added, ${existing.filter(({ file }) => !files.has(file)).length} removed.`);
  const incomplete = rows.filter((row) => !row.target_tier || !row.target_owner || !row.reason);
  if (incomplete.length > 0) console.log(`Review these rows and write a reason:\n${incomplete.map(({ file }) => `- ${file}`).join("\n")}`);
}

if (import.meta.main) {
  const [option, path, ...rest] = Bun.argv.slice(2);
  if (rest.length > 0 || (option !== undefined && (option !== "--write" || !path))) {
    console.error("Usage: bun packages/tooling/test/tier-scan.ts [--write <csv>]");
    process.exit(1);
  }
  const results = scanTiers(resolve(import.meta.dir, "../../.."));
  if (path) writeLedger(resolve(path), results);
  else console.log(results.map(describe).join("\n"));
}
