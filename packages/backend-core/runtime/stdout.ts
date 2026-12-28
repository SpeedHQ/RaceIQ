const BROKEN_PIPE_CODES = new Set(["EPIPE", "ERR_STREAM_DESTROYED"]);

let closed = false;
let onClosed: (() => void) | null = null;

function handleStdoutError(error: unknown): void {
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  if (typeof code !== "string" || !BROKEN_PIPE_CODES.has(code)) throw error;
  if (closed) return;
  closed = true;
  // Deferred so the listener can log without re-entering the write that failed.
  if (onClosed) queueMicrotask(onClosed);
}

process.stdout.on("error", handleStdoutError);

/** Writes to stdout until its reader disappears; a broken pipe must not crash the process that is shutting down. */
export function writeStdout(text: string): void {
  if (closed) return;
  try {
    process.stdout.write(text);
  } catch (error) {
    handleStdoutError(error);
  }
}

/** Registers what happens once when the process reading stdout is gone. */
export function setStdoutClosedHandler(handler: () => void): void {
  onClosed = handler;
  if (closed) queueMicrotask(handler);
}
