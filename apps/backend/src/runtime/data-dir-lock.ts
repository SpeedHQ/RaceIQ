import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { resolve } from "node:path";
import { dlopen, FFIType } from "bun:ffi";
import { Effect, Option } from "effect";
import { syncCreatedDirectories } from "@raceiq/capture-formats/session/durable-directory";
import { IS_COMPILED } from "@raceiq/runtime-config/paths";

/**
 * Exclusive, process-lifetime lock on a data directory.
 *
 * The lock must be released by the OS when the process dies, however it dies,
 * so a crashed or killed server never blocks the next start. Node's fs cannot
 * request an exclusive share mode on Windows, and a pid file needs stale-pid
 * heuristics, so each platform uses a kernel primitive that dies with the process:
 *  - Windows: a named pipe keyed by the directory. Only one process can create it;
 *    the handle closes on process exit. No file is left behind to go stale.
 *  - macOS/Linux: an advisory flock(2) on `<dir>/.raceiq-data.lock`, called through
 *    bun:ffi (libc is always present, no native dependency is added). The lock
 *    follows the open file description and is dropped on exit.
 */

const DATA_DIR_LOCK_FILE = ".raceiq-data.lock";
/** Windows only: holds the full named-pipe path of the server that owns the directory. */
const SERVER_PIPE_FILE = ".raceiq-server-pipe";
/** Describes the lock owner for messages and orphan detection. It never grants or blocks the lock. */
const SERVER_OWNER_FILE = ".raceiq-server-owner.json";
const ORPHAN_SHUTDOWN_TIMEOUT_MS = 180_000;
const LOCK_RETRY_MS = 250;

let shutdownHandler: (() => void) | null = null;

/**
 * Registers what a `shutdown` request received on the Windows lock pipe does.
 * Without a handler the request is answered `unavailable`.
 */
export function setDataDirShutdownHandler(handler: () => void): void {
  shutdownHandler = handler;
}

/**
 * Pipe protocol (Windows, default DACL): a client sends the line `shutdown\n`.
 * The server replies `ok\n` and then calls the handler, or replies `unavailable\n`
 * when none is registered. Any other input is ignored. The socket is closed after a reply.
 */
function handleClient(socket: Socket): void {
  let buffered = "";
  socket.setEncoding("utf8");
  socket.on("error", () => { socket.destroy(); });
  socket.on("data", (chunk: string) => {
    buffered += chunk;
    for (let newline = buffered.indexOf("\n"); newline >= 0; newline = buffered.indexOf("\n")) {
      const line = buffered.slice(0, newline).trim();
      buffered = buffered.slice(newline + 1);
      if (line !== "shutdown") continue;
      const handler = shutdownHandler;
      socket.end(handler ? "ok\n" : "unavailable\n", () => { handler?.(); });
      return;
    }
    if (buffered.length > 64) buffered = "";
  });
}

class DataDirInUseError extends Error {
  readonly dataDir: string;
  constructor(dataDir: string) {
    super(`Data directory is already in use by another RaceIQ server: ${dataDir}`);
    this.name = "DataDirInUseError";
    this.dataDir = dataDir;
  }
}

interface DataDirLock {
  release(): void;
}

function pipeNameFor(dir: string): string {
  const digest = createHash("sha256").update(dir.toLowerCase()).digest("hex").slice(0, 32);
  return `\\\\.\\pipe\\raceiq-data-dir-${digest}`;
}

function acquireWindows(dir: string): Promise<DataDirLock> {
  const pipeName = pipeNameFor(dir);
  return new Promise((resolvePromise, reject) => {
    const server: Server = createServer();
    server.once("error", (error: NodeJS.ErrnoException) => {
      reject(error.code === "EADDRINUSE" || error.code === "EACCES" ? new DataDirInUseError(dir) : error);
    });
    server.on("connection", handleClient);
    server.listen(pipeName, () => {
      server.unref();
      const pipeFile = resolve(dir, SERVER_PIPE_FILE);
      writeFileSync(pipeFile, pipeName);
      const removeIfOurs = () => {
        try {
          if (readFileSync(pipeFile, "utf8") === pipeName) rmSync(pipeFile, { force: true });
        } catch { /* already gone */ }
      };
      process.once("exit", removeIfOurs);
      resolvePromise({ release: () => { server.close(); removeIfOurs(); } });
    });
  });
}

const LOCK_EX = 2;
const LOCK_NB = 4;

function acquirePosix(dir: string): DataDirLock {
  const libc = dlopen(process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6", {
    flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  });
  const fd = openSync(resolve(dir, DATA_DIR_LOCK_FILE), "a");
  if (libc.symbols.flock(fd, LOCK_EX | LOCK_NB) !== 0) {
    closeSync(fd);
    libc.close();
    throw new DataDirInUseError(dir);
  }
  return {
    release() {
      closeSync(fd); // closing the descriptor drops the flock
      libc.close();
    },
  };
}

async function acquireDataDirLock(dataDir: string): Promise<DataDirLock> {
  const dir = resolve(dataDir);
  const firstCreated = mkdirSync(dir, { recursive: true });
  const lock = process.platform === "win32" ? await acquireWindows(dir) : acquirePosix(dir);
  recordOwner(dir);
  if (firstCreated !== undefined) {
    await syncCreatedDirectories(dir, firstCreated).catch((error) => {
      console.warn(`[System] Could not sync the new data directory ${dir}:`, error);
    });
  }
  return lock;
}

interface DataDirOwner {
  pid: number;
  /** Executable of a compiled server, or the checkout a source server runs from. */
  program: string;
  /** Desktop window process that owns the server; null for a server started on its own. */
  desktopHostPid: number | null;
}

function isDesktop(): boolean {
  return process.env.RACEIQ_DESKTOP === "1";
}

function recordOwner(dir: string): void {
  const hostPid = Number(process.env.RACEIQ_DESKTOP_HOST_PID);
  const owner: DataDirOwner = {
    pid: process.pid,
    program: IS_COMPILED ? process.execPath : process.cwd(),
    desktopHostPid: isDesktop() && Number.isInteger(hostPid) && hostPid > 0 ? hostPid : null,
  };
  const file = resolve(dir, SERVER_OWNER_FILE);
  writeFileSync(file, JSON.stringify(owner));
  process.once("exit", () => {
    if (readOwner(dir)?.pid === process.pid) rmSync(file, { force: true });
  });
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

/** Returns null when the owner is unknown: older RaceIQ versions write no owner file, and a crash leaves a stale one. */
function readOwner(dir: string): DataDirOwner | null {
  try {
    const value: Partial<DataDirOwner> = JSON.parse(readFileSync(resolve(dir, SERVER_OWNER_FILE), "utf8"));
    if (typeof value.pid !== "number" || typeof value.program !== "string" || !isAlive(value.pid)) return null;
    return { pid: value.pid, program: value.program, desktopHostPid: typeof value.desktopHostPid === "number" ? value.desktopHostPid : null };
  } catch {
    return null;
  }
}

function isOrphan(owner: DataDirOwner): boolean {
  return owner.desktopHostPid !== null && !isAlive(owner.desktopHostPid);
}

/** Reports to the desktop host, which reads JSON lines from stdout before the server is ready. */
function notifyDesktopHost(message: Record<string, unknown>): void {
  if (isDesktop()) writeSync(1, `${JSON.stringify(message)}\n`);
}

/** Succeeds with whether the owner accepted; a busy owner answers only once its event loop is free. */
const requestOwnerShutdown = (dir: string) => Effect.callback<boolean>((resume) => {
  const socket = connect(pipeNameFor(dir));
  let reply = "";
  socket.setEncoding("utf8");
  socket.on("connect", () => { socket.write("shutdown\n"); });
  socket.on("data", (chunk: string) => { reply += chunk; });
  socket.on("error", () => { socket.destroy(); });
  socket.on("close", () => { resume(Effect.succeed(reply.trim() === "ok")); });
  return Effect.sync(() => { socket.destroy(); });
});

const tryAcquire = (dir: string) => Effect.tryPromise({
  try: () => acquireDataDirLock(dir),
  catch: (error) => error,
}).pipe(Effect.catch((error) => error instanceof DataDirInUseError ? Effect.succeed(null) : Effect.fail(error)));

/** Succeeds with null when a server other than the orphan takes the directory first. */
const takeOverFromOrphan = (dir: string, orphan: DataDirOwner) => Effect.gen(function* () {
  let accepted = false;
  while (true) {
    const lock = yield* tryAcquire(dir);
    if (lock) return lock;
    const owner = readOwner(dir);
    if (owner && owner.pid !== orphan.pid) return null;
    if (owner && !accepted) accepted = yield* requestOwnerShutdown(dir);
    yield* Effect.sleep(LOCK_RETRY_MS);
  }
});

function exitInUse(dir: string, reason: "in-use" | "timeout"): never {
  const owner = readOwner(dir);
  notifyDesktopHost({ type: "raceiq-startup-blocked", reason, folder: dir, owner: owner?.program ?? null, pid: owner?.pid ?? null });
  const holder = owner ? ` (${owner.program}, process ${owner.pid})` : "";
  const waited = reason === "timeout" ? ". It is still finishing work from a previous session" : "";
  process.stderr.write(`[Server] ${new DataDirInUseError(dir).message}${holder}${waited}\n`);
  process.exit(1);
}

/** An owner that is exiting removes its file just before the lock is freed. */
async function retryForExitingOwner(dir: string): Promise<DataDirLock | null> {
  await Effect.runPromise(Effect.sleep(LOCK_RETRY_MS));
  return Effect.runPromise(tryAcquire(dir));
}

function isRecoverableOrphan(owner: DataDirOwner | null): owner is DataDirOwner {
  // Only Windows has a channel to ask the owner to stop.
  return process.platform === "win32" && isDesktop() && owner !== null && isOrphan(owner);
}

async function recoverFromOrphan(dir: string, orphan: DataDirOwner, orphanTimeoutMs: number): Promise<DataDirLock> {
  notifyDesktopHost({ type: "raceiq-startup-waiting" });
  const result = await Effect.runPromise(takeOverFromOrphan(dir, orphan).pipe(Effect.timeoutOption(orphanTimeoutMs)));
  if (Option.isNone(result)) return exitInUse(dir, "timeout");
  if (!result.value) return exitInUse(dir, "in-use");
  notifyDesktopHost({ type: "raceiq-startup-resumed" });
  return result.value;
}

async function acquireOrRecover(dir: string, orphanTimeoutMs: number): Promise<DataDirLock> {
  const first = await Effect.runPromise(tryAcquire(dir));
  if (first) return first;
  let owner = readOwner(dir);
  if (!owner) {
    const second = await retryForExitingOwner(dir);
    if (second) return second;
    owner = readOwner(dir);
  }
  return isRecoverableOrphan(owner) ? recoverFromOrphan(dir, owner, orphanTimeoutMs) : exitInUse(dir, "in-use");
}

let held: DataDirLock | null = null;

/**
 * Takes the process-wide lock, or prints the startup error and exits nonzero.
 * A desktop start first lets a server whose desktop window is gone shut down gracefully;
 * any other owner is left running.
 */
export async function acquireDataDirLockOrExit(dataDir: string, orphanTimeoutMs = ORPHAN_SHUTDOWN_TIMEOUT_MS): Promise<void> {
  if (held) return;
  try {
    held = await acquireOrRecover(resolve(dataDir), orphanTimeoutMs);
  } catch (error) {
    process.stderr.write(`[Server] Could not lock data directory ${dataDir}: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}

function releaseHeldDataDirLock(): void {
  held?.release();
  held = null;
}
