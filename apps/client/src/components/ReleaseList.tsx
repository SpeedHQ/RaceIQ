import { useState } from "react";
import { ReleaseNotes } from "@raceiq/settings/ui";
import { Button } from "@raceiq/client-ui/button";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import type { ReleaseInfo } from "@raceiq/shared/platform/runtime/version-info";

function Release({ release }: { release: ReleaseInfo }) {
  return (
    <div>
      <div className="flex items-baseline justify-between mb-1">
        <span className="text-xs font-medium text-app-text">v{release.version}</span>
        {release.date && <span className="text-xs text-app-text-muted">{new Date(release.date).toLocaleDateString(getLocale(), { year: "numeric", month: "short", day: "numeric" })}</span>}
      </div>
      <ReleaseNotes notes={release.notes} />
    </div>
  );
}

/** Release notes, newest first, with earlier releases behind a button. */
export function ReleaseList({ releases, className = "max-h-52" }: { releases: ReleaseInfo[]; className?: string }) {
  const [showEarlier, setShowEarlier] = useState(false);
  const [latest, ...older] = releases;
  if (!latest) return null;
  return (
    <div className={`overflow-y-auto space-y-3 ${className}`}>
      <Release release={latest} />
      {older.length > 0 && !showEarlier && (
        <Button variant="app-ghost" size="app-sm" onClick={() => setShowEarlier(true)}>
          {m.update_show_earlier_prefix()} {older.length} {m.update_show_earlier_suffix()}
        </Button>
      )}
      {showEarlier && older.map((release) => <Release key={release.version} release={release} />)}
    </div>
  );
}
