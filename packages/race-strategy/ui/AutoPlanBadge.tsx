import { m } from "@raceiq/client-platform/messages";
import { liveMessages } from "./live-messages";

export function AutoPlanBadge() {
  return <span data-testid="auto-plan-badge" className="shrink-0 rounded border border-app-accent/60 px-1.5 py-0.5 text-xs font-medium text-app-accent">{liveMessages(m).race_plan_auto_badge()}</span>;
}
