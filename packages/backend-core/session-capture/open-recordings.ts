import { resolve } from "node:path";

const readers = new Map<string, number>();

/** Identifies a file. Windows does not tell upper from lower case in paths. */
function pathKey(path: string): string {
  const absolute = resolve(path);
  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

/** Paths that are the same when they name the same file, however they are written. */
export class CapturePathSet extends Set<string> {
  override add(path: string): this {
    return super.add(pathKey(path));
  }

  override has(path: string): boolean {
    return super.has(pathKey(path));
  }
}

/** Keeps a recording file from being deleted until the returned function is called. */
export function holdRecordingOpen(path: string): () => void {
  const key = pathKey(path);
  readers.set(key, (readers.get(key) ?? 0) + 1);
  return () => {
    const left = readers.get(key)! - 1;
    if (left > 0) readers.set(key, left);
    else readers.delete(key);
  };
}

export function isRecordingOpen(path: string): boolean {
  return readers.has(pathKey(path));
}

export function openRecordings(): Iterable<string> {
  return readers.keys();
}
