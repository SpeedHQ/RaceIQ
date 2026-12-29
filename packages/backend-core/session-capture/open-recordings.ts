import { resolve } from "node:path";

const readers = new Map<string, number>();

/** Keeps a recording file from being deleted until the returned function is called. */
export function holdRecordingOpen(path: string): () => void {
  const key = resolve(path);
  readers.set(key, (readers.get(key) ?? 0) + 1);
  return () => {
    const left = readers.get(key)! - 1;
    if (left > 0) readers.set(key, left);
    else readers.delete(key);
  };
}

export function isRecordingOpen(path: string): boolean {
  return readers.has(resolve(path));
}

export function openRecordings(): Iterable<string> {
  return readers.keys();
}
