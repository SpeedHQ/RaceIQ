import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import type { ReleaseInfo } from "@raceiq/shared/platform/runtime/version-info";
import { ReleaseNotes } from "../ReleaseNotes";

const releaseDate = (date: string) => new Date(date).toLocaleDateString(getLocale(), { year: "numeric", month: "short", day: "numeric" });

/** Release notes, newest first. The version is named only when there is more than one release. */
export function ReleaseEntries({ releases }: { releases: readonly ReleaseInfo[] }) {
  return releases.map((release) => (
    <div key={release.version} className="space-y-2">
      <p className="flex gap-3 text-app-detail text-app-text-secondary">
        {releases.length > 1 && <span className="font-semibold tabular-nums text-app-text">v{release.version}</span>}
        {release.date && <span>{m.updates_released()} {releaseDate(release.date)}</span>}
      </p>
      <ReleaseNotes notes={release.notes} className="!max-w-none !border-0 !bg-transparent !p-0" />
    </div>
  ));
}
