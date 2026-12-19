export interface PreviousValueState { previous: unknown; armed: boolean; }
export const createPreviousValueState = (): PreviousValueState => ({ previous: undefined, armed: false });
