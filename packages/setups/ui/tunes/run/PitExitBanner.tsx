import { m } from "@raceiq/client-platform/messages";
import type { PitExitCall } from "./pit-exit-call";

export function PitExitBanner({ call }: { call: PitExitCall }) {
  const seconds = Math.floor(call.seconds);
  const note = call.clear
    ? m.experiment_test_clear_note({ seconds, car: call.car })
    : call.carsBeforeGap > 1
      ? m.experiment_test_wait_many({ count: call.carsBeforeGap, seconds, car: call.car })
      : m.experiment_test_wait_note({ seconds, car: call.car });
  return (
    <div className={`absolute inset-x-3.5 top-3.5 z-10 flex flex-wrap items-baseline gap-x-3.5 rounded-2xl px-4.5 py-2.5 text-app-on-filled ${call.clear ? "bg-status-success" : "bg-status-warning"}`}>
      <strong role="status" className="text-logbook-heading leading-none font-semibold">{call.clear ? m.experiment_test_clear() : m.experiment_test_wait()}</strong>
      <span className="text-app-heading font-medium">{note}</span>
      {!call.clear && <span className="text-app-subtext">{m.experiment_test_clear_in({ seconds: Math.ceil(call.clearInSeconds) })}</span>}
    </div>
  );
}
