import { DEFAULT_EXPERIMENT_FOCUS, type ExperimentFocus } from "@raceiq/shared/racing/experiments/focus";
import { useState } from "react";
import { FocusPicker } from "../FocusPicker";
import { useLaps } from "@raceiq/client-platform/hooks/laps";
import { m } from "@raceiq/client-platform/messages";
import { AppInput } from "@raceiq/client-ui/AppInput";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { useCreateExperiment } from "../../queries/experiments";
import { useSetupFiles } from "../../queries/setup-files";
import type { InitialSetup, StartCar, StartTrackOption } from "../../../contracts/start";
import { BaseSetupStep } from "../start/BaseSetupStep";
import { CarTrackFields } from "../start/CarTrackFields";
import { carFolder, findCar } from "../start/matching";
import { useBaseSetup } from "../start/useBaseSetup";
import { CARD_PILL, PRIMARY_PILL } from "../../tune/browser/styles";

const RECENT_PAIRS = 3;

export function NewExperimentModal({
  gameId,
  initialSetup,
  onClose,
  onCreated,
}: {
  gameId: "acc" | "ac-evo";
  initialSetup?: InitialSetup;
  onClose: () => void;
  onCreated: (id: number) => void;
}) {
  const create = useCreateExperiment();
  const { data } = useSetupFiles(gameId);
  const { data: laps = [] } = useLaps();
  const [focus, setFocus] = useState<ExperimentFocus>(DEFAULT_EXPERIMENT_FOCUS);
  const [carKey, setCarKey] = useState(initialSetup?.carId ?? "");
  const [trackId, setTrackId] = useState(initialSetup?.trackId ?? "");
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [fileNamesNoCar, setFileNamesNoCar] = useState(false);

  const cars = data?.cars ?? [];
  const trackOptions = data?.trackOptions ?? [];
  const car = findCar(cars, carKey);
  const track = trackOptions.find((option) => option.trackId === trackId);
  const base = useBaseSetup({
    gameId,
    car,
    track,
    allowLater: true,
    initialChoice: initialSetup ? { source: "library", tuneId: initialSetup.tuneId } : null,
    acceptFileCar: (fileCar) => {
      if (car && fileCar && fileCar.carId !== car.carId) return m.experiment_file_other_car({ car: fileCar.name.trim() });
      setFileNamesNoCar(!fileCar);
      if (fileCar) setCarKey(fileCar.carId);
      return null;
    },
  });

  const recent: { car: StartCar; track: StartTrackOption }[] = [];
  for (const lap of [...laps].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    if (recent.length === RECENT_PAIRS) break;
    if (lap.gameId && lap.gameId !== gameId) continue;
    const lapCar = findCar(cars, String(lap.carId));
    const lapTrack = trackOptions.find((option) => option.trackId === String(lap.trackId));
    if (lapCar && lapTrack && !recent.some((pair) => pair.car === lapCar && pair.track === lapTrack)) recent.push({ car: lapCar, track: lapTrack });
  }

  const missing = !car && !track ? m.experiment_missing_car_track() : !car ? m.experiment_missing_car() : !track ? m.experiment_missing_track() : base.missing;
  const submitLabel = m.experiment_create_button();
  const busy = submitting || base.pending;
  const effectiveName = name.trim() || (car && track ? `${car.name} @ ${track.name}` : "");

  const submit = async (useOriginal = false) => {
    if (!car || !track || missing || busy) return;
    setSubmitting(true);
    setCreateError(null);
    try {
      const setupPath = await base.resolve(useOriginal);
      if (setupPath === undefined) return;
      const created = await create.mutateAsync({
        gameId,
        name: effectiveName.slice(0, 120),
        carId: car.carId,
        trackId: track.trackId,
        carName: carFolder(gameId, car),
        trackName: track.folder,
        baseSetupPath: setupPath,
        focus,
      });
      onCreated(created.id);
    } catch {
      setCreateError(m.experiment_create_error());
    } finally {
      setSubmitting(false);
    }
  };

  const pickCar = (value: string) => {
    setCarKey(value);
    setFileNamesNoCar(false);
    base.forget("car");
  };
  const pickTrack = (value: string) => {
    setTrackId(value);
    base.forget("track");
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="lg" className="flex max-h-[90vh] w-[680px] max-w-[94vw] flex-col overflow-hidden">
        <DialogHeader className="min-w-0 shrink-0 pr-8">
          <DialogTitle className="truncate text-app-heading font-medium">{m.experiment_new_title()}</DialogTitle>
        </DialogHeader>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto">
          <section className="flex flex-col gap-2">
            <h3 className="text-app-subtext font-medium text-app-text">{m.experiment_section_focus()}</h3>
            <FocusPicker value={focus} onChange={setFocus} />
          </section>

          <section className="flex min-w-0 flex-col gap-2">
            <h3 className="text-app-subtext font-medium text-app-text">{m.experiment_section_car_track()}</h3>
            {recent.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-app-detail text-app-text-muted">{m.experiment_recent()}</span>
                {recent.map((pair) => (
                  <button type="button" className={CARD_PILL}
                    key={`${pair.car.carId}:${pair.track.trackId}`}
                    onClick={() => {
                      pickCar(pair.car.carId);
                      pickTrack(pair.track.trackId);
                    }}
                  >
                    {pair.car.name} · {pair.track.name}
                  </button>
                ))}
              </div>
            )}
            <CarTrackFields data={data} car={car} trackId={trackId} onCar={pickCar} onTrack={pickTrack} />
            {fileNamesNoCar && !car && <p className="text-app-detail text-status-warning">{m.experiment_file_car_unknown_ask()}</p>}
          </section>

          <section className="flex min-w-0 flex-col gap-2">
            <h3 className="text-app-subtext font-medium text-app-text">{m.experiment_section_base()}</h3>
            <BaseSetupStep gameId={gameId} base={base} car={car} track={track} trackOptions={trackOptions} allowLater submitLabel={submitLabel} onUseOriginal={() => void submit(true)} />
          </section>

          <label className="flex flex-col gap-1">
            <span className="text-app-detail text-app-text-muted">{m.experiment_session_name()}</span>
            <AppInput value={name} onChange={(e) => setName(e.target.value)} placeholder={car && track ? `${car.name} @ ${track.name}` : m.experiment_session_name()} maxLength={120}  />
          </label>
          {createError && (
            <p role="alert" className="text-app-detail text-status-danger">
              {createError}
            </p>
          )}
        </div>
        <DialogFooter className="-mx-0 -mb-0 shrink-0 flex-row flex-wrap items-center justify-end gap-2 border-0 bg-transparent p-0 pt-1">
          <p aria-live="polite" className="mr-auto min-w-0 text-app-detail text-app-text-muted">
            {missing ?? (base.choice.source === "later" ? m.experiment_ready() : m.experiment_ready_setup())}
          </p>
          <button type="button" className={CARD_PILL} onClick={onClose}>
            {m.common_cancel()}
          </button>
          <button type="button" className={PRIMARY_PILL} onClick={() => void submit()} disabled={busy || missing != null}>
            {submitting ? m.experiment_creating() : submitLabel}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
