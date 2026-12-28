const CANONICAL_REVERSE = 0;
const CANONICAL_NEUTRAL = 11;

/** `inputs.gear` uses the canonical encoding every parser emits: 0 = reverse, 11 = neutral, 1..10 = forward gears. */
export function formatGear(gear: number | undefined): string | undefined {
  if (gear === undefined || !Number.isInteger(gear) || gear < 0) return undefined;
  if (gear === CANONICAL_REVERSE) return "R";
  if (gear === CANONICAL_NEUTRAL) return "N";
  return String(gear);
}
