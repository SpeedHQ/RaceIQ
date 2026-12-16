let hostKeepRunning: boolean | undefined;

export function getKeepRunningWhenClosed(): boolean | undefined {
  return process.env.RACEIQ_DESKTOP === "1" ? hostKeepRunning : undefined;
}

export function setKeepRunningWhenClosed(value: boolean): void {
  process.stdout.write(`${JSON.stringify({ type: "raceiq-desktop-set", keepRunningWhenClosed: value })}\n`);
  hostKeepRunning = value;
}

export function applyDesktopWindowHostMessage(message: unknown): boolean {
  if (typeof message !== "object" || message === null) return false;
  const record = message as { type?: unknown; keepRunningWhenClosed?: unknown };
  if (record.type !== "raceiq-desktop-prefs") return false;
  if (typeof record.keepRunningWhenClosed === "boolean") hostKeepRunning = record.keepRunningWhenClosed;
  return true;
}
