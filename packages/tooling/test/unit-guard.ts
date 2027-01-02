/**
 * Bun preload for unit runs. It replaces calls that reach outside the process, so a misplaced test fails and says why.
 * The rules are in docs/contributing/tests.md.
 */
import { afterAll, afterEach, mock } from "bun:test";
import childProcess from "node:child_process";
import dgram from "node:dgram";
import { subscribe } from "node:diagnostics_channel";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { basename, dirname, relative, resolve } from "node:path";
import workerThreads from "node:worker_threads";

type Callable = (...args: never[]) => unknown;

const ROOT = resolve(import.meta.dir, "../../..");
const FILE_WRITERS = [
  "appendFile", "chmod", "copyFile", "cp", "createWriteStream", "link", "mkdir", "mkdtemp", "rename", "rm", "rmdir",
  "symlink", "truncate", "unlink", "utimes", "writeFile",
].flatMap((name) => [name, `${name}Sync`]);

/** Violations stay here until a hook reports them, because product code may catch the error. */
const violations: string[] = [];
/** The product logger writes its file on import, so almost every backend test would report it. The folder belongs to this run. */
const dataDir = resolve(process.env.DATA_DIR ?? ".");

function testFile(): string {
  const frame = /[^\s(]*[\\/]test[\\/][^\s(]*\.test\.tsx?/.exec(new Error().stack ?? "")?.[0] ?? Bun.main;
  return relative(ROOT, frame).replaceAll("\\", "/");
}

function forbid(call: string): never {
  const message = `${testFile()}: ${call} is not allowed in unit tests. Move this file to test/integration.`;
  violations.push(message);
  throw new Error(message);
}

/** Replaces the named functions; `allows` lets a call through by its arguments. */
function guard(target: object, label: string, names: readonly string[], allows?: (args: readonly unknown[]) => boolean): void {
  const members = target as Record<string, Callable | undefined>;
  for (const name of names) {
    const original = members[name];
    if (typeof original !== "function") continue;
    const call = label ? `${label}.${name}` : name;
    members[name] = new Proxy(original, {
      apply(real, self, args) {
        if (!allows?.(args)) forbid(call);
        return Reflect.apply(real, self, args);
      },
      construct(real, args, newTarget) {
        if (!allows?.(args)) forbid(call);
        return Reflect.construct(real, args, newTarget);
      },
    });
  }
}

function opensForReading([, flags]: readonly unknown[]): boolean {
  return flags === undefined || typeof flags === "function" || flags === "r" || flags === fs.constants.O_RDONLY;
}

/** An open file passed this check when it was opened. */
function writesLog([path]: readonly unknown[]): boolean {
  if (typeof path === "number") return true;
  if (typeof path !== "string") return false;
  const target = resolve(path);
  return target === dataDir || (dirname(target) === dataDir && /^raceiq.*\.log$/.test(basename(target)));
}

function isLocalData([input]: readonly unknown[]): boolean {
  return /^(data|blob):/.test(input instanceof Request ? input.url : String(input));
}

guard(Bun, "Bun", ["serve", "listen", "connect", "udpSocket", "spawn", "spawnSync", "write"]);
guard(globalThis, "", ["fetch"], isLocalData);
guard(globalThis, "", ["Worker", "WebSocket"]);
guard(childProcess, "child_process", ["exec", "execFile", "execFileSync", "execSync", "fork", "spawn", "spawnSync"]);
guard(workerThreads, "worker_threads", ["Worker"]);
guard(net, "net", ["connect", "createConnection", "createServer"]);
guard(dgram, "dgram", ["createSocket"]);
for (const [module, label] of [[http, "http"], [https, "https"]] as const) guard(module, label, ["createServer", "get", "request"]);
guard(fs, "fs", FILE_WRITERS, writesLog);
guard(fs, "fs", ["open", "openSync"], (args) => opensForReading(args) || writesLog(args));
guard(fsPromises, "fs/promises", FILE_WRITERS);
guard(fsPromises, "fs/promises", ["open"], opensForReading);
syncBuiltinESMExports();

subscribe("raceiq:database-turned-off", () => forbid("The database"));

const databasePackage = resolve(ROOT, "packages/db");
const sqliteDriver = Bun.resolveSync("libsql", Bun.resolveSync("@libsql/client/sqlite3", databasePackage));
// The chat modules create their store on import. This driver opens nothing, so only using it breaks the rule.
class ClosedDatabase {
  readonly open = true;

  prepare(sql: string): unknown {
    // The client checks a new connection and Mastra sets its options, both while the store is created.
    if (!/checkThatTheDatabaseCanBeOpened|^\s*PRAGMA\b/i.test(sql)) forbid(`Using a SQLite database (${sql.trim().slice(0, 60)})`);
    const statement = { safeIntegers: () => statement, raw: () => statement, columns: () => [], all: () => [], run: () => ({ changes: 0 }) };
    return statement;
  }

  exec(sql: string): void {
    this.prepare(sql);
  }

  close(): void {}
}
void mock.module(sqliteDriver, () => ({ default: ClosedDatabase }));

function failOnViolation(): void {
  if (violations.length) throw new Error([...new Set(violations.splice(0))].join("\n"));
}

afterEach(failOnViolation);
afterAll(failOnViolation);
