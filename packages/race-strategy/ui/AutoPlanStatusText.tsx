import type { AutoRacePlanStatus } from "@raceiq/shared/racing/strategy/auto-race-plan";
import { m as rawM } from "@raceiq/client-platform/messages";
import { uiStore } from "@raceiq/client-platform/stores/ui";
import { liveMessages, type LiveStrategyMessages } from "./live-messages";

function failedText(reason: AutoRacePlanStatus["reason"], m: LiveStrategyMessages): string {
  if (reason === "invalid-pit-stop-limits") return m.race_plan_auto_failed_limits_invalid();
  if (reason === "limit-cannot-be-met") return m.race_plan_auto_failed_limit();
  return m.race_plan_auto_failed_no_feasible();
}

function waitingText(autoPlan: AutoRacePlanStatus, m: LiveStrategyMessages): string {
  if (autoPlan.reason === "race-length") return m.race_plan_auto_waiting_race_length();
  if (autoPlan.reason === "capacity") return m.race_plan_auto_waiting_capacity();
  return m.race_plan_auto_waiting_laps();
}

export function AutoPlanStatusText({ autoPlan }: { autoPlan: AutoRacePlanStatus }) {
  const m = liveMessages(rawM);
  const className = "min-w-0 truncate text-xs text-app-text-secondary";
  if (autoPlan.state === "disabled") {
    return <span data-testid="live-plan-auto-disabled" className={className}>
      · {m.race_plan_auto_disabled()}
      {" "}
      <button type="button" className="underline hover:text-app-accent focus-visible:outline-2 focus-visible:outline-app-accent" onClick={() => uiStore.actions.openSettings("games")}>{m.race_plan_auto_open_settings()}</button>
    </span>;
  }
  if (autoPlan.state === "unavailable") {
    return <span data-testid="live-plan-auto-unavailable" className={className}>· {autoPlan.reason === "game" ? m.race_plan_auto_unavailable_game() : m.race_plan_auto_unavailable_not_race()}</span>;
  }
  if (autoPlan.state === "waiting") return <span role="status" data-testid="live-plan-auto-waiting" className={className}>· {waitingText(autoPlan, m)}</span>;
  if (autoPlan.state === "failed") return <span role="status" data-testid="live-plan-auto-failed" className={className}>· {failedText(autoPlan.reason, m)}</span>;
  return null;
}
