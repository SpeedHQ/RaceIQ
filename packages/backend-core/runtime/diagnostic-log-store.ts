import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";

const ACTIVE_NAME = "raceiq.log";
const ROTATED_RE = /^raceiq(?:-|\.)(?:\d|20\d{2}).*\.log$/;
const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024;
const DEFAULT_RETENTION_MS = 25 * 60 * 60 * 1000;
const ACTIVE_FILE_CHECK_MS = 1_000;

type DiagnosticLogStoreOptions = {
  directory: string;
  now?: () => number;
  maxFileBytes?: number;
  retentionMs?: number;
};

export function createDiagnosticLogStore(options: DiagnosticLogStoreOptions) {
  const now = options.now ?? Date.now;
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const retentionMs = options.retentionMs ?? DEFAULT_RETENTION_MS;
  const activePath = join(options.directory, ACTIVE_NAME);
  let counter = 0;
  let activeFile: number | null = null;
  let activeSize = 0;
  let activeCheckedAt = 0;
  let rotationFailed = false;
  mkdirSync(options.directory, { recursive: true });

  function files(): string[] {
    try {
      return readdirSync(options.directory).filter((name) => ROTATED_RE.test(name));
    } catch {
      return [];
    }
  }

  function prune(): void {
    const cutoff = now() - retentionMs;
    for (const name of files()) {
      const path = join(options.directory, name);
      try {
        if (statSync(path).mtimeMs < cutoff) unlinkSync(path);
      } catch {
        // Best effort; readable files remain available.
      }
    }
  }

  function closeActive(): void {
    if (activeFile === null) return;
    const file = activeFile;
    activeFile = null;
    try { closeSync(file); } catch { /* The file is reopened by the next write. */ }
  }

  function isStillActive(file: number): boolean {
    try {
      return statSync(activePath, { bigint: true }).ino === fstatSync(file, { bigint: true }).ino;
    } catch {
      return false;
    }
  }

  // Worker threads and the desktop shell append to and rotate the same file, so the
  // handle and size kept here go stale without this store doing anything.
  function syncActive(): number {
    if (activeFile !== null && !isStillActive(activeFile)) closeActive();
    activeFile ??= openSync(activePath, "a");
    activeSize = fstatSync(activeFile).size;
    activeCheckedAt = now();
    rotationFailed = false;
    return activeFile;
  }

  function rotate(): void {
    closeActive();
    try {
      const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
      let path: string;
      do {
        counter += 1;
        path = join(options.directory, `raceiq-${stamp}-${process.pid}-${counter}.log`);
      } while (existsSync(path));
      renameSync(activePath, path);
      prune();
      syncActive();
    } catch {
      syncActive();
      rotationFailed = true;
    }
  }

  function append(data: Buffer): void {
    try {
      appendFileSync(activeFile ?? syncActive(), data);
      activeSize += data.byteLength;
    } catch (error) {
      closeActive();
      throw error;
    }
  }

  function startRun(): void {
    try {
      syncActive();
      if (activeSize >= maxFileBytes) rotate();
      append(Buffer.from(`=== RaceIQ started ${new Date(now()).toISOString()} ===\n`));
      prune();
    } catch {
      // Logging must not prevent application startup.
    } finally {
      // Every worker thread starts a run, but few log directly; idle ones must not keep a handle.
      closeActive();
    }
  }

  function write(line: string): void {
    const data = Buffer.from(line);
    const exceedsLimit = () => activeSize > 0 && activeSize + data.byteLength > maxFileBytes;
    try {
      const checkDue = Math.abs(now() - activeCheckedAt) >= ACTIVE_FILE_CHECK_MS;
      if (activeFile === null || checkDue || (exceedsLimit() && !rotationFailed)) syncActive();
      if (exceedsLimit() && !rotationFailed) rotate();
      append(data);
    } catch {
      // Preserve application behavior when diagnostics storage is unavailable.
    }
  }

  function readRetainedText(): string {
    const cutoff = now() - retentionMs;
    const eligible = files()
      .map((name) => ({ name, path: join(options.directory, name) }))
      .filter(({ path }) => {
        try { return statSync(path).mtimeMs >= cutoff; } catch { return false; }
      })
      .sort((a, b) => {
        const sa = statSync(a.path); const sb = statSync(b.path);
        return sa.mtimeMs - sb.mtimeMs || a.name.localeCompare(b.name);
      });
    const paths = [...eligible.map(({ path }) => path), activePath];
    const chunks: Buffer[] = [];
    for (const path of paths) {
      try {
        if (!existsSync(path)) continue;
        const data = readFileSync(path);
        if (data.length) {
          if (chunks.length && !chunks[chunks.length - 1].subarray(-1).equals(Buffer.from("\n"))) chunks.push(Buffer.from("\n"));
          chunks.push(data);
        }
      } catch {
        if (chunks.length && !chunks[chunks.length - 1].subarray(-1).equals(Buffer.from("\n"))) chunks.push(Buffer.from("\n"));
        chunks.push(Buffer.from("[diagnostic log read failed]\n"));
      }
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  return { startRun, write, readRetainedText };
}
