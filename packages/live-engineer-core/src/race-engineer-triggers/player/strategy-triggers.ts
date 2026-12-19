import type { RaceEngineerTriggerFunction } from "../contracts";
import type { PreviousValueState } from "../common";
import { familyTrigger } from "../dispatch";

export const triggerPitStops = familyTrigger("PitStops");
export const triggerFuel = familyTrigger("Fuel");
export const triggerBattery: RaceEngineerTriggerFunction<PreviousValueState> = () => null;
export const triggerStrategy = familyTrigger("Strategy");
export const triggerPushNow = familyTrigger("PushNow");
