import { m } from "@raceiq/client-platform/messages";
import { MAP_MODE_LABELS, type MapMode, type MapView } from "./map-modes";

export function MapModeButton({ option, mode, missing, gameName, onModeChange }: { option: MapMode; mode: MapMode; missing: boolean; gameName: string; onModeChange: (mode: MapMode) => void }) {
  return (
    <button type="button" aria-pressed={option === mode} disabled={missing} onClick={() => onModeChange(option)}
      className="min-h-9 cursor-pointer rounded-full px-3 text-left text-app-detail font-medium text-app-text-secondary hover:text-app-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-app-accent disabled:cursor-not-allowed disabled:text-app-text-dim aria-pressed:bg-app-selected aria-pressed:text-app-text @5xl/workspace:min-h-7">
      {MAP_MODE_LABELS[option]()}
      {missing && <span className="block pb-1 text-app-label font-normal">{m.compare_map_not_sent({ game: gameName })}</span>}
    </button>
  );
}

export function MapLegend({ view, className, listClassName }: { view: Pick<MapView, "legend" | "note">; className: string; listClassName: string }) {
  return (
    <div className={className}>
      <ul className={listClassName}>
        {view.legend.map(({ text, color }) => (
          <li key={text} className="flex items-center gap-2"><span aria-hidden="true" className="h-[3px] w-3.5 shrink-0" style={{ background: color }} />{text}</li>
        ))}
      </ul>
      {view.note && <p>{view.note}</p>}
    </div>
  );
}
