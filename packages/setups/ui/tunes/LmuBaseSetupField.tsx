import { m } from "@raceiq/client-platform/messages";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import type { LmuSetupFile, useLmuSetupFiles } from "../queries/lmu-setups";

/** Readable setups for a car and track. A car or track LMU metadata does not know is matched by its name or folder. */
export function lmuFilesFor(files: readonly LmuSetupFile[], { car, track }: { car?: string | null; track?: string | null }): LmuSetupFile[] {
  return files.filter((file) => !file.error && (!car || file.carId === car || file.carName === car) && (!track || file.trackId === track || file.trackFolder === track));
}

export function LmuBaseSetupField({ files, listing, value, onChange }: { files: readonly LmuSetupFile[]; listing: Pick<ReturnType<typeof useLmuSetupFiles>, "data" | "error">; value: string; onChange: (path: string) => void }) {
  const error = listing.error?.message ?? listing.data?.error;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-app-detail text-app-text-muted">{m.experiment_base_setup()}</span>
      <SearchSelect
        value={value}
        onChange={onChange}
        options={files.map((file) => ({ value: file.path, label: file.trackFolder ? `${file.fileName} \u00b7 ${file.trackName}` : file.fileName }))}
        ariaLabel={m.experiment_base_setup()}
        placeholder={m.experiment_search_setups()}
      />
      {error && <p role="alert" className="text-app-detail text-status-danger">{error}</p>}
      {!error && listing.data && files.length === 0 && <p className="text-app-detail text-app-text-muted">{m.import_no_files()}</p>}
    </div>
  );
}
