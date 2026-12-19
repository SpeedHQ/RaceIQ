import type { PreviousValueState } from "../common";
import { familyTrigger } from "../dispatch";

export type SessionTriggerState = PreviousValueState;
export const triggerPosition = familyTrigger("Position");
export const triggerLapCounter = familyTrigger("LapCounter");
export const triggerRaceTime = familyTrigger("RaceTime");
export const triggerSessionEndMessages = familyTrigger("SessionEndMessages");
