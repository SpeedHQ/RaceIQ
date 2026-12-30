import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { m } from "@raceiq/client-platform/messages";
import { useLiveStrategyState } from "./live-strategy-state";
import { StrategyPlanActions } from "./PitEstimate";

const PILL = "h-9.5 !rounded-full !border-transparent bg-app-card px-4 text-app-subtext hover:bg-app-card-raised dark:bg-app-card dark:hover:bg-app-card-raised";

/** Race plan picker and strategy timeline for a page header. */
export function RacePlanControls({ view, pit }: { view: LiveTelemetryView; pit: LivePitData | null }) {
  const state = useLiveStrategyState({ view, pit });
  if (!state) return null;
  return <div data-testid="race-plan-controls" className="flex min-w-0 flex-wrap items-center gap-2">
    <StrategyPlanActions state={state} planLabel={m.race_plan_title()} buttonClassName={PILL} timelineIcon />
  </div>;
}
