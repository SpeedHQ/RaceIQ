export const replayScenerySetting = "spectate-scenery";

export function isReplaySceneryEnabled(): boolean {
  try {
    return localStorage.getItem(replayScenerySetting) === "true";
  } catch {
    return false;
  }
}
