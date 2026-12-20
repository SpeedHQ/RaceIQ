const WINDOW = 5;

function meanOfLast(values: readonly number[]): number {
  const start = Math.max(0, values.length - WINDOW);
  let total = 0;
  for (let i = start; i < values.length; i++) total += values[i]!;
  return total / (values.length - start);
}

/** Abnormally long (formation, safety car, pit) or short (cut, rewind) lap against the recent average. */
export function isLapTimeOutlier(history: readonly number[], lapTime: number): boolean {
  if (history.length < 2) return false;
  const average = meanOfLast(history);
  return lapTime > average * 2 || lapTime < average * 0.3;
}

/** Average of the last five clean laps; null until two clean laps exist. */
export function cleanLapAverageSeconds(cleanLaps: readonly number[]): number | null {
  return cleanLaps.length >= 2 ? meanOfLast(cleanLaps) : null;
}

/** Applies the pit tracker's lap-time outlier rule to saved lap times in order. */
export function cleanLapAverageFromLaps(lapSeconds: readonly number[]): number | null {
  const history: number[] = [];
  const clean: number[] = [];
  for (const lap of lapSeconds) {
    if (!(lap > 10)) continue;
    if (!isLapTimeOutlier(history, lap)) clean.push(lap);
    history.push(lap);
  }
  return cleanLapAverageSeconds(clean);
}
