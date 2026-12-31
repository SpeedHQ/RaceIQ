import { m } from "@raceiq/client-platform/messages";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";

export function IRacingLiveWaiting() {
  const connected = useTelemetryStore((state) => state.connected);
  return (
    <section data-live-dashboard-layout className="w-full max-w-2xl self-center rounded-app-card bg-app-card px-7 py-[26px]">
      <h1 className="text-app-title font-semibold">{m.iracing_live_waiting_title()}</h1>
      {!connected && <p className="mt-1 text-app-body text-status-warning">{m.iracing_live_disconnected()}</p>}
      <p className="mt-2 text-app-body leading-relaxed text-app-text-secondary">{m.iracing_live_waiting_description()}</p>
      <p className="mt-4 text-app-subtext text-app-text-muted">{m.iracing_live_position_note()}</p>
    </section>
  );
}
