import type { RaceEngineerTriggerFunction } from "../contracts";
import type { PreviousValueState } from "../common";

// No watch selection exists in the engineer input/config; never invent watched cars.
export const triggerWatchedOpponents: RaceEngineerTriggerFunction<PreviousValueState> = () => null;

// ACC, AC Evo and Forza do not publish a source-backed skill rating.
export const triggerRatings: RaceEngineerTriggerFunction<PreviousValueState> = () => null;

// ACC/AC Evo/Forza do not expose an assigned frozen-order target.
export const triggerFrozenOrderMonitor: RaceEngineerTriggerFunction<PreviousValueState> = () => null;
