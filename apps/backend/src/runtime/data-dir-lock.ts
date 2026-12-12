import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { resolve } from "node:path";
import { dlopen, FFIType } from "bun:ffi";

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

export const DATA_DIR_LOCK_FILE = ".raceiq-data.lock";
/** Windows only: holds the full named-pipe path of the server that owns the directory. */
export const SERVER_PIPE_FILE = ".raceiq-server-pipe";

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

export class DataDirInUseError extends Error {
  readonly dataDir: string;
  constructor(dataDir: string) {
    super(`Data directory is already in use by another RaceIQ server: ${dataDir}`);
    this.name = "DataDirInUseError";
    this.dataDir = dataDir;
  }
}

export interface DataDirLock {
  release(): void;
}

function acquireWindows(dir: string): Promise<DataDirLock> {
  const digest = createHash("sha256").update(dir.toLowerCase()).digest("hex").slice(0, 32);
  const pipeName = `\\\\.\\pipe\\raceiq-data-dir-${digest}`;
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

export async function acquireDataDirLock(dataDir: string): Promise<DataDirLock> {
  const dir = resolve(dataDir);
  mkdirSync(dir, { recursive: true });
  return process.platform === "win32" ? acquireWindows(dir) : acquirePosix(dir);
}

let held: DataDirLock | null = null;

/** Takes the process-wide lock, or prints the startup error and exits nonzero. */
export async function acquireDataDirLockOrExit(dataDir: string): Promise<void> {
  if (held) return;
  try {
    held = await acquireDataDirLock(dataDir);
  } catch (error) {
    if (error instanceof DataDirInUseError) {
      process.stderr.write(`[Server] ${error.message}\n`);
    } else {
      process.stderr.write(`[Server] Could not lock data directory ${dataDir}: ${error instanceof Error ? error.message : String(error)}\n`);
    }
    process.exit(1);
  }
}

export function releaseHeldDataDirLock(): void {
  held?.release();
  held = null;
}
