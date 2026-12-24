import { RefreshCw } from "lucide-react";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { m } from "@/paraglide/messages";
import { useTelemetryStore } from "@/stores/telemetry";

export function DriverLapProcessingNotice() {
  const processing = useTelemetryStore((state) => state.driverLapsProcessing);
  if (!processing) return null;

  return (
    <Alert
      role="status"
      style={{ bottom: "calc(1rem + var(--radio-dock-clearance, 0px))" }}
      className="pointer-events-none fixed right-4 z-30 w-fit max-w-72 border-app-border bg-app-surface text-app-text shadow-lg"
    >
      <RefreshCw aria-hidden="true" className="animate-spin" />
      <AlertTitle>{m.driver_laps_processing()}</AlertTitle>
    </Alert>
  );
}
