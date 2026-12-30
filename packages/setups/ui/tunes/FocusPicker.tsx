import { EXPERIMENT_FOCUSES, type ExperimentFocus } from "@raceiq/shared/racing/experiments/focus";
import { m } from "@raceiq/client-platform/messages";
import { PRESSABLE } from "../tune/browser/styles";

/**
 * Pick what a NEW experiment starts by varying — the car or the driver.
 *
 * Game-agnostic on purpose. Focus is a property of an experiment, not of a
 * game: every game's new-experiment modal offers the same choice, and the only
 * thing that differs per game is what a base setup looks like (a file for
 * ACC/AC-EVO, a telemetry capture for F1). An earlier cut inlined this markup
 * inside the ACC/AC-EVO modal, which silently meant F1 experiments could only
 * ever open on the car.
 *
 * Presented as a starting mode rather than a type, because it is switchable
 * from the workspace at any point (see FocusSwitcher) — nothing here is a
 * commitment.
 */
export function FocusPicker({
  value,
  onChange,
  label,
}: {
  value: ExperimentFocus;
  onChange: (focus: ExperimentFocus) => void;
  /** Overridable so a game whose flow needs different wording can supply it. */
  label?: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-app-detail text-app-text-muted">{label ?? m.experiment_start_by_varying()}</span>
      <div className="grid grid-cols-2 gap-2">
        {EXPERIMENT_FOCUSES.map((f) => (
          <button key={f} type="button" onClick={() => onChange(f)} aria-pressed={value === f} className={`rounded-2xl bg-app-card-raised px-3.5 py-3 text-left hover:bg-app-selected aria-pressed:bg-app-selected ${PRESSABLE}`}>
            <div className="text-app-subtext font-medium text-app-text">{f === "driver" ? m.experiment_focus_driver() : m.experiment_focus_setup()}</div>
            <div className="mt-0.5 text-app-detail text-app-text-muted">{f === "driver" ? m.experiment_focus_driver_hint() : m.experiment_focus_setup_hint()}</div>
          </button>
        ))}
      </div>
      <p className="text-app-detail text-app-text-muted">{m.experiment_focus_switch_hint()}</p>
    </div>
  );
}
