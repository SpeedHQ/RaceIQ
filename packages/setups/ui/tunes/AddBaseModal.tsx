import { type ReactNode, useState } from "react";
import type { StartCar } from "../../contracts/start";
import { m } from "@raceiq/client-platform/messages";
import { AppInput } from "@raceiq/client-ui/AppInput";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { useAddBase, useExperiment } from "../queries/experiments";
import { useSetupFiles } from "../queries/setup-files";
import { BaseSetupStep } from "./start/BaseSetupStep";
import { CarTrackFields } from "./start/CarTrackFields";
import { findCar } from "./start/matching";
import { type BaseChoice, type BaseSetup, useBaseSetup } from "./start/useBaseSetup";

function initialBaseChoice(source: "library" | "file" | undefined): BaseChoice | null {
  if (source === "library") return { source: "library", tuneId: null };
  return source === "file" ? { source: "file", file: null } : null;
}

/** Refuses a file for another car, and adopts the file's car when none is picked. */
function acceptCar(car: StartCar | undefined, fileCar: StartCar | undefined, adopt: (carId: string) => void): string | null {
  if (!fileCar) return null;
  if (!car) {
    adopt(fileCar.carId);
    return null;
  }
  return fileCar.carId === car.carId ? null : m.experiment_file_other_car({ car: fileCar.name });
}

function missingField(car: StartCar | undefined, track: unknown, missingSetup: string | null): string | null {
  if (!car) return m.experiment_missing_car();
  return track ? missingSetup : m.experiment_missing_track();
}

function AddErrorNotice({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="text-xs text-status-danger">
      {message}
    </p>
  );
}

export function useAddBaseSubmit({ sessionId, base, blocked, onClose, onAdded }: { sessionId: number; base: Pick<BaseSetup, "pending" | "resolve">; blocked: boolean; onClose: () => void; onAdded?: (versionId: number) => void }) {
  const addBase = useAddBase();
  const [label, setLabel] = useState("");
  const [setHead, setSetHead] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const busy = submitting || base.pending;

  const submit = async (useOriginal = false) => {
    if (blocked || busy) return;
    setSubmitting(true);
    setAddError(null);
    try {
      const setupPath = await base.resolve(useOriginal);
      if (!setupPath) return;
      const version = await addBase.mutateAsync({ sessionId, setupPath, label: label.trim() || undefined, setHead });
      onAdded?.(version.id);
      onClose();
    } catch {
      setAddError(m.tunes_add_base_error());
    } finally {
      setSubmitting(false);
    }
  };

  return { label, setLabel, setHead, setSetHead, submitting, addError, busy, submit };
}

/** Everything around the choice of setup: label, head switch and the submit row. */
export function AddBaseDialog({ form, missing, onClose, children }: { form: ReturnType<typeof useAddBaseSubmit>; missing: string | null; onClose: () => void; children: ReactNode }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="lg" showCloseButton={false} overlayClassName="bg-app-bg/60" className="flex max-h-[90vh] max-w-[94vw] flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle className="text-sm font-semibold text-app-text">{m.tunes_add_base_title()}</DialogTitle>
          <DialogDescription className="text-xs text-app-text-dim">{m.tunes_add_base_description()}</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto">
          {children}
          <label className="flex flex-col gap-1">
            <span className="text-app-compact uppercase tracking-wider text-app-text-muted">{m.tunes_optional_label()}</span>
            <AppInput value={form.label} onChange={(e) => form.setLabel(e.target.value)} placeholder={m.tunes_base_placeholder()} maxLength={200} className="text-xs" />
          </label>
          <label className="flex items-center gap-2 text-xs text-app-text-dim">
            <input type="checkbox" checked={form.setHead} onChange={(e) => form.setSetHead(e.target.checked)} />
            {m.tunes_switch_to_current_head()}
          </label>
          <AddErrorNotice message={form.addError} />
        </div>
        <DialogFooter className="-mx-0 -mb-0 flex-row flex-wrap items-center justify-end gap-2 border-0 bg-transparent p-0">
          <p aria-live="polite" className="mr-auto min-w-0 text-app-compact text-app-text-dim">
            {missing}
          </p>
          <Button variant="app-outline" size="app-sm" onClick={onClose}>
            {m.common_cancel()}
          </Button>
          <Button variant="app-primary" size="app-sm" onClick={() => void form.submit()} disabled={form.busy || missing != null}>
            {form.submitting ? m.tunes_adding_base() : m.tunes_add_base_title()}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Adds another root to an experiment's version forest. The car is the
 * experiment's own; the track starts on the experiment's layout.
 */
export function AddBaseModal({
  gameId,
  sessionId,
  lockedCar,
  initialSource,
  onClose,
  onAdded,
}: {
  gameId: "acc" | "ac-evo";
  sessionId: number;
  lockedCar?: string;
  initialSource?: "library" | "file";
  onClose: () => void;
  onAdded?: (versionId: number) => void;
}) {
  const { data } = useSetupFiles(gameId);
  const { data: experiment } = useExperiment(sessionId);
  const [carKey, setCarKey] = useState(lockedCar ?? "");
  const [pickedTrack, setPickedTrack] = useState<string | null>(null);

  const trackOptions = data?.trackOptions ?? [];
  const car = findCar(data?.cars ?? [], carKey);
  const trackId = pickedTrack ?? experiment?.trackId ?? "";
  const track = trackOptions.find((option) => option.trackId === trackId);
  const base = useBaseSetup({
    gameId,
    car,
    track,
    allowLater: false,
    initialChoice: initialBaseChoice(initialSource),
    acceptFileCar: (fileCar) => acceptCar(car, fileCar, setCarKey),
  });
  const missing = missingField(car, track, base.missing);
  const form = useAddBaseSubmit({ sessionId, base, blocked: Boolean(missing), onClose, onAdded });

  return (
    <AddBaseDialog form={form} missing={missing} onClose={onClose}>
      <CarTrackFields
        data={data}
        car={car}
        trackId={trackId}
        lockedCar={lockedCar != null}
        onCar={(value) => {
          setCarKey(value);
          base.forget("car");
        }}
        onTrack={(value) => {
          setPickedTrack(value);
          base.forget("track");
        }}
      />
      <BaseSetupStep gameId={gameId} base={base} car={car} track={track} trackOptions={trackOptions} allowLater={false} submitLabel={m.tunes_add_base_title()} onUseOriginal={() => void form.submit(true)} />
    </AddBaseDialog>
  );
}
