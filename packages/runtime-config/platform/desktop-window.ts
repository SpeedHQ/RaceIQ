let hostKeepRunning: boolean | undefined;
let hostStartAtLogin: boolean | undefined;
let folderPicked: ((directory: string | null) => void) | undefined;

const send = (message: object) => process.stdout.write(`${JSON.stringify(message)}\n`);

export function getKeepRunningWhenClosed(): boolean | undefined {
  return process.env.RACEIQ_DESKTOP === "1" ? hostKeepRunning : undefined;
}

export function setKeepRunningWhenClosed(value: boolean): void {
  send({ type: "raceiq-desktop-set", keepRunningWhenClosed: value });
  hostKeepRunning = value;
}

/** Undefined outside the desktop app, and where the app cannot start itself at login. */
export function getStartAtLogin(): boolean | undefined {
  return process.env.RACEIQ_DESKTOP === "1" ? hostStartAtLogin : undefined;
}

export function setStartAtLogin(value: boolean): void {
  send({ type: "raceiq-desktop-set", startAtLogin: value });
  hostStartAtLogin = value;
}

/** Opens the system's folder dialog on the app window; null when the driver closes it. One at a time. */
export function pickDesktopFolder(directory: string): Promise<string | null> {
  const picked = Promise.withResolvers<string | null>();
  folderPicked = picked.resolve;
  send({ type: "raceiq-pick-folder", directory });
  return picked.promise;
}

export function applyDesktopWindowHostMessage(message: unknown): boolean {
  if (typeof message !== "object" || message === null) return false;
  const record = message as { type?: unknown; keepRunningWhenClosed?: unknown; startAtLogin?: unknown; directory?: unknown };
  if (record.type === "raceiq-folder-picked") {
    folderPicked?.(typeof record.directory === "string" ? record.directory : null);
    folderPicked = undefined;
    return true;
  }
  if (record.type !== "raceiq-desktop-prefs") return false;
  if (typeof record.keepRunningWhenClosed === "boolean") hostKeepRunning = record.keepRunningWhenClosed;
  if (typeof record.startAtLogin === "boolean") hostStartAtLogin = record.startAtLogin;
  return true;
}
