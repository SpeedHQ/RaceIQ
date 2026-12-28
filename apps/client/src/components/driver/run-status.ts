import * as m from "@raceiq/client-platform/messages";
import type { DriverProfileState } from "../../hooks/driver-profile";

const LABELS: Record<DriverProfileState, () => string> = {
  queued: m.driver_status_queued,
  running: m.driver_status_running,
  succeeded: m.driver_status_current,
  failed: m.driver_status_failed,
  disabled: m.driver_status_current,
  "not-configured": m.driver_provider_not_configured,
};

export function runStatusLabel(state: DriverProfileState): string {
  return LABELS[state]();
}
