import { useEffect, useId, useRef, useState } from "react";
import { useOnlineHost } from "../hooks/raceiq-online";
import { PILL } from "../settings/SettingsCard";

type ConfirmActionProps = {
  label: string;
  question: string;
  help: string;
  cancelLabel: string;
  disabled: boolean;
  describedBy?: string;
  /** Resolves to the message to show when it did not work. */
  onConfirm: () => Promise<string | null>;
};

/** A button that first asks, then keeps the question open with the reason when the action failed. */
export function ConfirmAction({ label, question, help, cancelLabel, disabled, describedBy, onConfirm }: ConfirmActionProps) {
  const { Button } = useOnlineHost();
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState<"idle" | "asking" | "cancelled">("idle");
  const [running, setRunning] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const asking = step === "asking";
  useEffect(() => { if (asking) panel.current?.focus(); }, [asking]);

  function cancel() {
    if (running) return;
    setFailure(null);
    setStep("cancelled");
  }
  async function confirm() {
    setRunning(true);
    setFailure(null);
    try {
      const message = await onConfirm();
      setFailure(message);
      if (message === null) setStep("idle");
    } finally {
      setRunning(false);
    }
  }

  if (!asking) return <Button variant="app-outline" className={PILL} autoFocus={step === "cancelled"} disabled={disabled} aria-describedby={describedBy} onClick={() => setStep("asking")}>{label}</Button>;
  return (
    <div
      ref={panel}
      role="group"
      tabIndex={-1}
      aria-labelledby={`${id}-question`}
      aria-describedby={`${id}-help`}
      aria-busy={running}
      onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); cancel(); } }}
      className="w-full space-y-3 rounded-2xl bg-app-card-raised px-4.5 py-3.5 text-app-subtext outline-none focus-visible:ring-2 focus-visible:ring-app-accent"
    >
      <p id={`${id}-question`} className="font-semibold text-app-text">{question}</p>
      <p id={`${id}-help`} className="text-app-text-secondary">{help}</p>
      {failure && <p role="alert" className="text-status-danger">{failure}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="app-outline" className={PILL} disabled={running} onClick={cancel}>{cancelLabel}</Button>
        <Button variant="destructive-outline" className={PILL} disabled={running || disabled} onClick={() => void confirm()}>{label}</Button>
      </div>
    </div>
  );
}
