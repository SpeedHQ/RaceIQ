import { m } from "@raceiq/client-platform/messages";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import type { StartCar, StartSetupFiles } from "../../../contracts/start";
import { filesForTrack, isCarFile } from "./matching";

/** Every car and exact layout is selectable; setup counts are information only. */
export function CarTrackFields({
  data,
  car,
  trackId,
  lockedCar,
  onCar,
  onTrack,
}: {
  data: StartSetupFiles | undefined;
  car: StartCar | undefined;
  trackId: string;
  lockedCar?: boolean;
  onCar: (carId: string) => void;
  onTrack: (trackId: string) => void;
}) {
  const files = data?.files ?? [];
  const trackOptions = data?.trackOptions ?? [];
  const carOptions = (data?.cars ?? [])
    .map((candidate) => {
      const count = files.filter((file) => isCarFile(candidate, file)).length;
      return { value: candidate.carId, label: count ? `${candidate.name} (${count})` : m.experiment_no_setups_yet({ car: candidate.name }) };
    })
    .sort((a, b) => a.label.localeCompare(b.label));

  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
      {!lockedCar && (
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-app-compact uppercase tracking-wider text-app-text-muted">{m.label_car()}</span>
          <SearchSelect className="w-full" ariaLabel={m.label_car()} value={car?.carId ?? ""} onChange={onCar} options={carOptions} placeholder={data ? m.experiment_search_cars() : m.common_loading()} />
        </div>
      )}
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-app-compact uppercase tracking-wider text-app-text-muted">{m.experiment_track_layout()}</span>
        <SearchSelect
          className="w-full"
          ariaLabel={m.experiment_track_layout()}
          value={trackId}
          onChange={onTrack}
          placeholder={data ? m.experiment_search_tracks() : m.common_loading()}
          options={trackOptions
            .map((option) => {
              const count = car ? filesForTrack(files, car, option, trackOptions).length : 0;
              return { value: option.trackId, label: count ? `${option.name} (${count})` : option.name };
            })
            .sort((a, b) => a.label.localeCompare(b.label))}
        />
      </div>
    </div>
  );
}
