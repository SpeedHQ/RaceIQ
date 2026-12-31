export function syncSlotIndex(slots: Map<string, number>, cached: readonly string[] | null, ids: readonly string[]): void {
  if (cached === ids) return;
  let same = cached !== null && cached.length === ids.length;
  for (let index = 0; same && index < ids.length; index += 1) same = cached![index] === ids[index];
  if (same) return;
  slots.clear();
  for (let index = 0; index < ids.length; index += 1) slots.set(ids[index]!, index);
}
