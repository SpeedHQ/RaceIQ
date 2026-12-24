import { MAX_ANALYSE_LAPS } from "../contracts/search";

/** Analyse shows its no-valid-laps state only when nothing was requested explicitly; a requested non-pace lap still opens. */
export function showsNoValidLaps(requestedLapIds: readonly number[] | null | undefined, evaluationLaps: readonly unknown[]): boolean {
  return requestedLapIds == null && evaluationLaps.length === 0;
}

/** Resolve the laps Analyse displays: an explicit `laps` selection wins over automatic evaluation laps, whatever their classification. */
export function resolveLapSelection<T extends { id: number }>({ laps, evaluationLaps, search, stayOnSessionReview }: {
  laps: T[];
  evaluationLaps: T[];
  search: { laps?: string; primary?: number };
  stayOnSessionReview: boolean;
}) {
  const requestedIds = search.laps?.split(",").map(Number);
  // Unselected Analyse returns the memoized evaluation list itself, keeping dependent memos stable across renders.
  const displayedLaps = stayOnSessionReview && requestedIds && requestedIds.every(Number.isInteger)
    ? laps.filter((lap) => requestedIds.includes(lap.id))
    : evaluationLaps;
  const selectionInvalid = stayOnSessionReview && (requestedIds != null && (
    requestedIds.length === 0 || requestedIds.length > MAX_ANALYSE_LAPS || requestedIds.some((id) => !Number.isInteger(id) || id <= 0) ||
    displayedLaps.length !== requestedIds.length || (search.primary != null && !requestedIds.includes(search.primary))
  ));
  const primaryLapId = stayOnSessionReview ? (selectionInvalid ? 0 : search.primary ?? displayedLaps[0]?.id ?? 0) : evaluationLaps[0]?.id ?? 0;
  const primaryLap = displayedLaps.find((lap) => lap.id === primaryLapId) ?? displayedLaps[0];
  return { displayedLaps, selectionInvalid, primaryLapId, primaryLap };
}
