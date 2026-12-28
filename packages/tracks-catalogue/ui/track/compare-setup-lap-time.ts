export function compareSetupLapTime(a: { lapTime?: string }, b: { lapTime?: string }): number {
  if (!a.lapTime) return 1;
  if (!b.lapTime) return -1;
  return a.lapTime.localeCompare(b.lapTime);
}
