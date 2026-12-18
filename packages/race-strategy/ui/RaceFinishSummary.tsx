import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts";
import type { RacePlannerFuelUnit } from "@raceiq/race-strategy-core/contracts/race-planner-state";
import { fuelValueText } from "./strategy-format";
import { liveMessages } from "./live-messages";

export function RaceFinishSummary({ pit, fuelUnit, m }: { pit: LivePitData | null; fuelUnit: RacePlannerFuelUnit; m: RaceStrategyMessages }) {
  if (!pit) return null;
  const lm = liveMessages(m);
  const laps = pit.raceLapsRemaining;
  const hasLaps = laps != null && Number.isFinite(laps);
  const hasFuelToFinish = pit.fuelToFinish != null && Number.isFinite(pit.fuelToFinish);
  const hasFuelToAdd = pit.pitRequired !== false && pit.fuelToAdd != null && Number.isFinite(pit.fuelToAdd) && pit.fuelToAdd > 0;
  const noStop = pit.pitRequired === false;
  if (!hasLaps && !hasFuelToFinish && !noStop) return null;
  const lapsText = hasLaps ? (Number.isInteger(laps) ? String(laps) : laps.toFixed(1)) : null;
  return <div data-testid="race-finish-summary" className="flex flex-wrap items-baseline justify-center gap-x-3 gap-y-1 text-base text-app-text-secondary">
    {lapsText != null && <span data-testid="race-finish-laps" className="text-lg font-semibold text-app-text" data-source={pit.raceLapsRemainingSource ?? ""}>{pit.raceLapsRemainingSource === "time" ? lm.race_finish_laps_time({ laps: lapsText }) : lm.race_finish_laps_laps({ laps: lapsText })}</span>}
    {hasFuelToFinish && <span data-testid="race-finish-fuel">{lm.race_finish_fuel_to_finish({ value: fuelValueText(pit.fuelToFinish, fuelUnit, m) })}</span>}
    {hasFuelToAdd && <span data-testid="race-finish-fuel-to-add">{lm.race_finish_fuel_to_add({ value: fuelValueText(pit.fuelToAdd, fuelUnit, m) })}</span>}
    {noStop && <span data-testid="race-finish-no-stop" className="font-semibold text-status-success">{lm.race_finish_no_stop()}</span>}
  </div>;
}
