import { BEEP_FAR_M, type LiveRadarCar } from "@raceiq/shared/telemetry/live/radar";
import { beepFastestMs } from "../../src/proximity-beeper";

export const player = { lengthM: 4.8, widthM: 1.8 };
export const FASTEST_MS = beepFastestMs();
export const car = (forwardM: number, rightM: number, alongside: LiveRadarCar["alongside"] = "none"): LiveRadarCar => ({ id: "1", forwardM, rightM, headingRad: null, alongside });
export const positions = (cars: LiveRadarCar[], farM = BEEP_FAR_M) => ({ source: "positions", state: "live", player, beepFarM: farM, cars, left: 0, right: 0 }) as const;
