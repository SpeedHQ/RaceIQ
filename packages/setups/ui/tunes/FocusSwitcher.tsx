import { EXPERIMENT_FOCUSES, type ExperimentFocus } from "@raceiq/shared/racing/experiments/focus";
import { useEffect, useRef, useState } from "react";
import { m } from "@raceiq/client-platform/messages";
import { AppInput } from "@raceiq/client-ui/AppInput";
import { ToggleGroup03 } from "@raceiq/client-ui/toggle-group-03";
import { useSetExperimentFocus } from "../queries/experiments";
import { CARD_PILL, PRIMARY_PILL } from "../tune/browser/styles";

/**
 * Switch what an experiment is working on, mid-session.
 *
 * The driver fixes a balance problem, then wants to work on braking — same car,
 * same track, same experiment. So this is a mode toggle, not a setting buried in
 * an edit dialog, and it sits in the workspace header where the change of intent
 * actually happens.
 *
 * Switching asks for an optional reason because the switch is appended to the
 * experiment's focus ledger and that entry is immutable — there is no later
 * moment at which the note could be added. It stays optional: an unexplained
 * switch is recorded honestly as unexplained rather than blocked or invented.
 */
export function FocusSwitcher({ experimentId, focus }: { experimentId: number; focus: ExperimentFocus }) {
  const setFocus = useSetExperimentFocus();
  const [pending, setPending] = useState<ExperimentFocus | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const noteRef = useRef<HTMLInputElement>(null);

  // Focus the note field when the popover opens. A ref + effect rather than the
  // `autoFocus` attribute: autoFocus fires on mount regardless of context, which
  // is what the a11y rule objects to; this only steals focus at the moment the
  // driver deliberately opened the dialog.
  useEffect(() => {
    if (pending) noteRef.current?.focus();
  }, [pending]);

  const commit = async () => {
    if (!pending) return;
    setError(null);
    try {
      await setFocus.mutateAsync({ id: experimentId, focus: pending, note: note.trim() || null });
      setPending(null);
      setNote("");
    } catch (err) {
      setError(err instanceof Error ? err.message : m.experiment_focus_switch_error());
    }
  };

  const focusName = (value: ExperimentFocus) => (value === "driver" ? m.experiment_focus_driver() : m.experiment_focus_setup());

  return (
    <div className="relative">
      <ToggleGroup03
        ariaLabel={m.experiment_focus_legend()}
        options={EXPERIMENT_FOCUSES.map((value) => ({ value, label: focusName(value) }))}
        value={focus}
        onValueChange={(value) => {
          const next = EXPERIMENT_FOCUSES.find((option) => option === value);
          if (!next || next === focus) return;
          setPending(next);
          setNote("");
        }}
        variant="pills"
      />

      {pending && (
        <div className="absolute right-0 z-20 mt-2 w-[min(20rem,calc(100vw-2rem))] rounded-2xl bg-app-card-raised p-3.5">
          <p className="text-app-detail text-app-text">
            {m.experiment_switch_to()} <span className="font-semibold">{focusName(pending)}</span>
          </p>
          <p className="mt-1 text-app-detail text-app-text-muted">{pending === "driver" ? m.experiment_focus_driver_hint() : m.experiment_focus_setup_hint()}</p>
          <p className="mt-1 text-app-detail text-app-text-muted">{m.experiment_focus_versions_note()}</p>
          <AppInput
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void commit();
              if (e.key === "Escape") setPending(null);
            }}
            placeholder={m.experiment_focus_reason_placeholder()}
            maxLength={2000}
            ref={noteRef}
            className="mt-2 w-full text-app-detail"
          />
          {error && <div className="mt-1.5 text-app-detail text-status-danger">{error}</div>}
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" className={`${CARD_PILL} !bg-app-selected`} onClick={() => setPending(null)}>
              {m.common_cancel()}
            </button>
            <button type="button" className={PRIMARY_PILL} onClick={() => void commit()} disabled={setFocus.isPending}>
              {setFocus.isPending ? m.experiment_switching() : m.experiment_switch()}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
