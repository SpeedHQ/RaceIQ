import type { ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";

export async function killAndWait(
  proc: ChildProcess,
  signal: NodeJS.Signals,
  timeoutMs = 10_000,
): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  const { promise, resolve: resolveExit, reject } = Promise.withResolvers<void>();
  const timer = setTimeout(
    () => reject(new Error(`process did not exit within ${timeoutMs}ms`)),
    timeoutMs,
  );
  proc.on("exit", () => {
    clearTimeout(timer);
    resolveExit();
  });
  if (proc.connected) proc.send({ type: "shutdown" });
  else proc.kill(signal);
  return promise;
}

export async function removeProcessDirectory(dataDir: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      // The system can release files of an ended process late.
      rmSync(dataDir, { recursive: true, force: true, maxRetries: attempt === 0 ? 0 : 3, retryDelay: 100 });
      return;
    } catch (error) {
      if (process.platform !== "win32" || attempt === 9) throw error;
      // A closed libsql database stays open until the garbage collector finalizes its statements.
      if (typeof Bun !== "undefined") Bun.gc(true);
      else globalThis.gc?.();
      await new Promise<void>((resolveTurn) => setImmediate(resolveTurn));
    }
  }
}
