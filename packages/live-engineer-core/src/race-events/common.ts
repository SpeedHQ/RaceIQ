export interface PreviousValueState { previous: unknown; armed: boolean; }
export const createPreviousValueState = (): PreviousValueState => ({ previous: undefined, armed: false });

export const enumCode = (value: unknown): number | undefined => {
  if (typeof value === "number") return Number.isInteger(value) ? value : undefined;
  return typeof value === "string" && /^-?\d+$/.test(value) ? Number(value) : undefined;
};
