function sameInput(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
}

/** Several cards read the same strategy in one render, so the latest result is kept for equal inputs. */
export function keepLatest<Input extends object, Output>(build: (input: Input) => Output): (input: Input) => Output {
  let latest: { input: Input; output: Output } | null = null;
  return (input) => {
    const known = latest?.input;
    if (!latest || !known || !(Object.keys(input) as (keyof Input)[]).every((key) => sameInput(known[key], input[key]))) latest = { input, output: build(input) };
    return latest.output;
  };
}
