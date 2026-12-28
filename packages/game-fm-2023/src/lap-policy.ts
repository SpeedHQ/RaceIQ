import { forzaPitTransitionEvidence } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import { DEFAULT_LAP_DETECTOR_POLICY, type LapDetectorPolicy } from "@raceiq/telemetry-core/processor/lap-policy";

export const FM_2023_LAP_DETECTOR_POLICY: LapDetectorPolicy = {
	...DEFAULT_LAP_DETECTOR_POLICY,
	// Silence and race-off also happen during FM pit service.
	continuesSession: (reason) => reason === "silence-timeout",
	retainLapOnSilence: true,
	pitTransition(previous, next, raceOffObserved) {
		const evidence = forzaPitTransitionEvidence(previous, next, raceOffObserved);
		if (!evidence.detected) return null;
		return `raceOff=${evidence.raceOffObserved} timingGap=${evidence.timingGap} fuel=${evidence.fuelIncreased} tires=${evidence.tireWearRefreshed}`;
	},
};
