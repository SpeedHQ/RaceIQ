import { DEFAULT_EXPERIMENT_FOCUS, type ExperimentFocus } from "@raceiq/shared/racing/experiments/focus";
import { lmuCarCatalog, lmuTrackCatalog } from "@raceiq/game-lmu-metadata/catalog";
import { type ReactNode, useState } from "react";
import { m } from "@raceiq/client-platform/messages";
import { AppInput } from "@raceiq/client-ui/AppInput";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { useCreateExperiment } from "../../queries/experiments";
import { type LmuSetupListing, useLmuSetupFiles } from "../../queries/lmu-setups";
import { FocusPicker } from "../FocusPicker";
import { LmuBaseSetupField, lmuFilesFor } from "../LmuBaseSetupField";

interface Choice { value: string; label: string; id: string | null }

const byLabel = (a: Choice, b: Choice) => a.label.localeCompare(b.label);

/** Catalog entries plus whatever else the setup folders name. */
function carChoices(listing: LmuSetupListing | undefined): Choice[] {
  const cars = new Map<string, Choice>(lmuCarCatalog.map((car) => [car.id, { value: car.id, label: car.name, id: car.id }]));
  for (const { carId, carName } of listing?.files ?? []) {
    if (!carId && carName) cars.set(carName, { value: carName, label: carName, id: null });
  }
  return [...cars.values()].sort(byLabel);
}

function trackChoices(listing: LmuSetupListing | undefined): Choice[] {
  const tracks = new Map<string, Choice>(lmuTrackCatalog.map((track) => [track.id, { value: track.id, label: track.name, id: track.id }]));
  for (const { trackId, folder, trackName } of listing?.tracks ?? []) {
    if (!trackId) tracks.set(folder, { value: folder, label: trackName, id: null });
  }
  return [...tracks.values()].sort(byLabel);
}

function missingField(car: Choice | undefined, track: Choice | undefined, needsSetup: boolean): string | null {
  if (!car && !track) return m.experiment_missing_car_track();
  if (!car) return m.experiment_missing_car();
  if (!track) return m.experiment_missing_track();
  return needsSetup ? m.experiment_missing_setup() : null;
}

function resolveChoices(listing: LmuSetupListing | undefined, carValue: string, trackValue: string) {
  const cars = carChoices(listing);
  const tracks = trackChoices(listing);
  const car = cars.find((option) => option.value === carValue);
  const track = tracks.find((option) => option.value === trackValue);
  if (!car || !track) return { cars, tracks, car, track, files: [], defaultName: "" };
  const files = lmuFilesFor(listing?.files ?? [], { car: car.value, track: track.value });
  return { cars, tracks, car, track, files, defaultName: `${car.label} @ ${track.label}` };
}

export function NewLmuExperimentModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: number) => void }) {
  const listing = useLmuSetupFiles();
  const create = useCreateExperiment();
  const [focus, setFocus] = useState<ExperimentFocus>(DEFAULT_EXPERIMENT_FOCUS);
  const [carValue, setCarValue] = useState("");
  const [trackValue, setTrackValue] = useState("");
  const [setupPath, setSetupPath] = useState("");
  const [name, setName] = useState("");

  const { cars, tracks, car, track, files, defaultName } = resolveChoices(listing.data, carValue, trackValue);
  const setup = files.find((file) => file.path === setupPath);
  const missing = missingField(car, track, focus === "car" && !setup);

  const submit = () => {
    if (!car || !track || missing) return;
    create.mutate(
      {
        gameId: "lmu",
        name: (name.trim() || defaultName).slice(0, 120),
        carId: car.id,
        trackId: track.id,
        carName: car.label,
        trackName: track.label,
        baseSetupPath: setup?.path ?? null,
        focus,
      },
      { onSuccess: (created) => onCreated(created.id) },
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="lg" className="flex max-h-[90vh] w-[680px] max-w-[94vw] flex-col overflow-hidden">
        <DialogHeader className="min-w-0 shrink-0 pr-8">
          <DialogTitle className="truncate text-sm font-semibold">{m.experiment_new_title()}</DialogTitle>
        </DialogHeader>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto">
          <Section title={m.experiment_section_focus()}>
            <FocusPicker value={focus} onChange={setFocus} />
          </Section>
          <Section title={m.experiment_section_car_track()}>
            <SearchSelect value={carValue} onChange={(value) => { setCarValue(value); setSetupPath(""); }} options={cars} ariaLabel={m.label_car()} placeholder={m.experiment_search_cars()} />
            <SearchSelect value={trackValue} onChange={(value) => { setTrackValue(value); setSetupPath(""); }} options={tracks} ariaLabel={m.label_track()} placeholder={m.experiment_search_tracks()} />
          </Section>
          {car && track && (
            <Section title={m.experiment_section_base()}>
              <LmuBaseSetupField files={files} listing={listing} value={setupPath} onChange={setSetupPath} />
            </Section>
          )}
          <label className="flex flex-col gap-1">
            <span className="text-app-compact uppercase tracking-wider text-app-text-muted">{m.experiment_session_name()}</span>
            <AppInput value={name} onChange={(event) => setName(event.currentTarget.value)} placeholder={defaultName || m.experiment_session_name()} maxLength={120} className="text-xs" />
          </label>
          {create.isError && <p role="alert" className="text-xs text-status-danger">{create.error.message || m.experiment_create_error()}</p>}
        </div>
        <DialogFooter className="-mx-0 -mb-0 shrink-0 flex-row flex-wrap items-center justify-end gap-2 border-0 bg-transparent p-0 pt-1">
          <p aria-live="polite" className="mr-auto min-w-0 text-app-compact text-app-text-dim">{missing ?? m.experiment_ready_setup()}</p>
          <Button variant="app-outline" size="app-md" onClick={onClose}>{m.common_cancel()}</Button>
          <Button variant="app-primary" size="app-md" disabled={create.isPending || missing !== null} onClick={submit}>{create.isPending ? m.experiment_creating() : m.experiment_create_button()}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h3 className="text-xs font-semibold text-app-text">{title}</h3>
      {children}
    </section>
  );
}
