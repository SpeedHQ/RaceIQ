/**
 * Address of each setup in a track's full list. Setups with the same description are numbered
 * from the second on, so each can be opened; pass the unfiltered list, or filters change the numbers.
 */
export function setupIds<T>(setups: readonly T[], describe: (setup: T) => string): Map<T, string> {
  const seen = new Map<string, number>();
  return new Map(setups.map((setup) => {
    const id = btoa(describe(setup)).replace(/=+$/, "");
    const count = (seen.get(id) ?? 0) + 1;
    seen.set(id, count);
    return [setup, count === 1 ? id : `${id}-${count}`];
  }));
}
