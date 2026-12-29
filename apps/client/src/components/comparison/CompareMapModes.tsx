import { m } from "@raceiq/client-platform/messages";
import { MAP_MODE_LABELS, type MapMode, type MapView } from "./compare-map-modes";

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
              {modes.map((option) => {
                const missing = unavailable.has(option);
                return (
                  <button key={option} type="button" aria-pressed={option === mode} disabled={missing} onClick={() => onModeChange(option)}
                    className="min-h-9 cursor-pointer rounded-full px-3 text-left text-app-detail font-medium text-app-text-secondary hover:text-app-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-app-accent disabled:cursor-not-allowed disabled:text-app-text-dim aria-pressed:bg-app-surface-hover aria-pressed:text-app-text @5xl/workspace:min-h-7">
                    {MAP_MODE_LABELS[option]()}
                    {missing && <span className="block pb-1 text-app-label font-normal">{m.compare_map_not_sent({ game: gameName })}</span>}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <div className="grid content-start gap-2 text-app-detail text-app-text-secondary @5xl/workspace:min-h-34">
        <ul className="flex flex-wrap gap-x-4 gap-y-1 @5xl/workspace:grid">
          {view.legend.map(({ text, color }) => (
            <li key={text} className="flex items-center gap-2"><span aria-hidden="true" className="h-[3px] w-3.5 shrink-0" style={{ background: color }} />{text}</li>
          ))}
        </ul>
        {view.note && <p>{view.note}</p>}
      </div>
    </div>
  );
}
