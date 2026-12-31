import { m } from "@raceiq/client-platform/messages";
import { MapLegend, MapModeButton, type MapMode, type MapView } from "@raceiq/session-analyse/ui";

const GROUPS: { label: () => string; modes: MapMode[] }[] = [
  { label: () => m.label_result(), modes: ["time", "speed"] },
  { label: () => m.analyse_driving(), modes: ["line", "brake", "throttle"] },
  { label: () => m.label_car(), modes: ["grip", "balance", "fuel", "wear"] },
];

/** What the map can be colored by, with the legend of the chosen mode. */
export function CompareMapModes({ mode, onModeChange, unavailable, gameName, view }: {
  mode: MapMode;
  onModeChange: (mode: MapMode) => void;
  unavailable: ReadonlySet<MapMode>;
  gameName: string;
  view: Pick<MapView, "legend" | "note">;
}) {
  return (
    <div className="grid min-w-0 content-center gap-3.5">
      <div className="flex min-w-0 flex-wrap gap-2 @5xl/workspace:flex-col">
        {GROUPS.map(({ label, modes }) => (
          <div key={modes[0]} role="group" aria-label={label()} className="grid min-w-0 content-start gap-1">
            <p aria-hidden="true" className="pl-3 text-app-detail text-app-text-secondary">{label()}</p>
            <div className="flex min-w-0 flex-wrap rounded-app-card bg-app-card p-[3px] @5xl/workspace:flex-col @5xl/workspace:flex-nowrap">
              {modes.map((option) => <MapModeButton key={option} option={option} mode={mode} missing={unavailable.has(option)} gameName={gameName} onModeChange={onModeChange} />)}
            </div>
          </div>
        ))}
      </div>
      <MapLegend view={view} className="grid content-start gap-2 text-app-detail text-app-text-secondary @5xl/workspace:min-h-34" listClassName="flex flex-wrap gap-x-4 gap-y-1 @5xl/workspace:grid" />
    </div>
  );
}
