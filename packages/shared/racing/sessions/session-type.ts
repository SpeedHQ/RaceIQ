/** Practice and LMU test days have timing ranks, not race result positions. */
export function isPracticeSession(type: string | null | undefined): boolean {
  const normalized = type?.trim().toLowerCase();
  return normalized === "test-day" || normalized?.startsWith("practice") === true;
}

/** Sessions where choosing a lap reference is useful, including game-specific time trials. */
export function isReferencePracticeSession(type: string | null | undefined): boolean {
  const normalized = type?.trim().toLowerCase().replaceAll("_", "-");
  return isPracticeSession(normalized)
    || normalized === "short-practice"
    || normalized === "offline-testing"
    || normalized === "test"
    || normalized === "time-trial"
    || normalized === "time-attack"
    || normalized === "hotlap"
    || normalized === "hot-stint";
}
