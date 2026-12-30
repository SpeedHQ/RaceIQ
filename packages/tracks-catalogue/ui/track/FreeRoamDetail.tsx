import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { AppInput } from "@raceiq/client-ui/AppInput";
import { Button } from "@raceiq/client-ui/button";
import { fetchEvoSceneAvailable } from "../rpc";
import type { TrackInfo } from "@raceiq/shared/racing/tracks/track-info";
import { InlineTrackMap } from "./InlineTrackMap";
import { FREE_ROAM_MARKER_STYLE, FREE_ROAM_MARKER_TYPES, foldText, markerDescription, markerKey, type FreeRoamMarker, type FreeRoamMarkerType } from "./free-roam/markers";

const MARKER_PX = 22;

function MarkerIcon({ type, size }: { type: FreeRoamMarkerType; size: number }) {
  const { icon: Icon, color } = FREE_ROAM_MARKER_STYLE[type];
  return (
    <span className="flex shrink-0 items-center justify-center rounded-full text-white" style={{ width: size, height: size, background: color }}>
      <Icon size={Math.round(size * 0.6)} strokeWidth={2.25} aria-hidden />
    </span>
  );
}

/** Detail view of a free-roam world: an explorable road map with the game's points of interest. Only Time Attack runs and sprints are recorded, and they are listed on their own tabs, so there are no laps here. */
export function FreeRoamDetail({ track, onBack }: { track: TrackInfo & { mapUrl: string }; onBack: () => void }) {
  const { data: sceneAvailable = false } = useQuery({ queryKey: ["evo-scene-available"], queryFn: fetchEvoSceneAvailable, retry: false });
  const [markers, setMarkers] = useState<FreeRoamMarker[]>([]);
  const [hidden, setHidden] = useState<ReadonlySet<FreeRoamMarkerType>>(new Set());
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ x: number; y: number; nonce: number } | null>(null);
  const locale = getLocale();

  // Search names and the visible description, ignoring case and accents ("nurburg" finds "Nürburg").
  const query = foldText(search.trim());
  const matching = useMemo(
    () => (query ? markers.filter((marker) => foldText(`${marker.name} ${markerDescription(marker, locale) ?? ""}`).includes(query)) : markers),
    [markers, query, locale],
  );
  const groups = useMemo(
    () => FREE_ROAM_MARKER_TYPES.map((type) => ({
      type,
      markers: matching.filter((marker) => marker.type === type).sort((a, b) => a.name.localeCompare(b.name, locale)),
    })).filter((group) => group.markers.length > 0),
    [matching, locale],
  );
  const visible = matching.filter((marker) => !hidden.has(marker.type));

  const select = (marker: FreeRoamMarker) => {
    setSelected(markerKey(marker));
    setFocus((current) => ({ x: marker.x, y: marker.z, nonce: (current?.nonce ?? 0) + 1 }));
  };
  const toggleType = (type: FreeRoamMarkerType) => {
    setHidden((current) => {
      const next = new Set(current);
      if (!next.delete(type)) next.add(type);
      return next;
    });
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col p-4">
      <div className="mb-4 flex shrink-0 flex-col gap-1">
        <div className="flex min-w-0 items-center gap-3">
          <Button
            type="button"
            variant="app-ghost"
            size="app-sm"
            onClick={onBack}
            className="shrink-0 text-app-label text-app-text-secondary hover:text-app-text rounded bg-app-surface-alt hover:bg-app-surface-hover transition-colors"
          >
            &larr; {m.common_back()}
          </Button>
          <div className="min-w-0 text-app-heading font-semibold text-app-text">
            {track.name}{track.variant ? ` - ${track.variant}` : ""}
          </div>
        </div>
        <p className="text-app-subtext text-app-text-dim">{m.trackdetail_free_roam_note()}</p>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 @3xl/workspace:flex-row">
        <InlineTrackMap
          src={track.mapUrl}
          alt={m.trackdetail_map_alt({ track: track.name, variant: track.variant })}
          satellite={sceneAvailable ? track.satelliteUrl ?? undefined : undefined}
          roadChart={sceneAvailable ? track.roadChartUrl ?? undefined : undefined}
          layers="roads"
          className="min-h-[320px] flex-1 rounded-lg border border-app-border bg-app-bg"
          onMarkers={setMarkers}
          focus={focus}
          overlay={(project, zoom) => visible.map((marker) => {
            const { left, top } = project(marker.x, marker.z);
            const key = markerKey(marker);
            const active = key === selected;
            return (
              <button
                key={key}
                type="button"
                data-marker-type={marker.type}
                aria-label={marker.name}
                aria-pressed={active}
                title={marker.name}
                onClick={() => select(marker)}
                className={`absolute flex items-center gap-1 rounded-full ${active ? "z-20 ring-2 ring-app-accent" : "z-10"}`}
                style={{ left, top, transform: `translate(-${MARKER_PX / 2}px, -50%) scale(${1 / zoom})`, transformOrigin: `${MARKER_PX / 2}px 50%` }}
              >
                <MarkerIcon type={marker.type} size={MARKER_PX} />
                {active && <span className="whitespace-nowrap rounded bg-app-surface/90 px-1.5 py-0.5 text-app-label text-app-text shadow">{marker.name}</span>}
              </button>
            );
          })}
        />
        <aside className="flex max-h-[60vh] min-h-0 flex-col gap-2 overflow-hidden rounded-lg border border-app-border bg-app-surface @3xl/workspace:order-first @3xl/workspace:max-h-none @3xl/workspace:w-80" aria-label={m.track_map_poi_title()}>
          <div className="shrink-0 border-b border-app-border px-3 py-2">
            <div className="text-app-body font-medium text-app-text">{m.track_map_poi_title()}</div>
            <AppInput
              type="search"
              placeholder={m.track_map_poi_search()}
              aria-label={m.track_map_poi_search()}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="mt-2 w-full"
            />
            <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label={m.track_map_poi_filter()}>
              {groups.map(({ type, markers: entries }) => (
                <button
                  key={type}
                  type="button"
                  aria-pressed={!hidden.has(type)}
                  onClick={() => toggleType(type)}
                  className={`flex items-center gap-1 rounded-full border border-app-border px-1.5 py-0.5 text-app-caption ${hidden.has(type) ? "text-app-text-dim opacity-50" : "text-app-text-secondary"}`}
                >
                  <MarkerIcon type={type} size={14} />
                  {FREE_ROAM_MARKER_STYLE[type].label()} {entries.length}
                </button>
              ))}
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">
            {groups.filter(({ type }) => !hidden.has(type)).map(({ type, markers: entries }) => (
              <section key={type} className="mb-2">
                <h3 className="sticky top-0 bg-app-surface px-2 py-1 text-app-caption uppercase tracking-wide text-app-text-dim">{FREE_ROAM_MARKER_STYLE[type].label()}</h3>
                <ul>
                  {entries.map((marker) => {
                    const key = markerKey(marker);
                    const active = key === selected;
                    const description = active ? markerDescription(marker, locale) : undefined;
                    return (
                      <li key={key}>
                        <button
                          type="button"
                          aria-current={active || undefined}
                          onClick={() => select(marker)}
                          className={`flex w-full items-start gap-2 rounded px-2 py-1.5 text-left text-app-label ${active ? "bg-app-accent/10 text-app-text" : "text-app-text-secondary hover:bg-app-surface-hover"}`}
                        >
                          <MarkerIcon type={marker.type} size={18} />
                          <span className="min-w-0">
                            <span className="block">{marker.name}</span>
                            {description && <span className="mt-1 block text-app-caption text-app-text-dim">{description}</span>}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
            {visible.length === 0 && markers.length > 0 && <p className="px-2 py-4 text-center text-app-label text-app-text-dim">{m.track_map_poi_no_match()}</p>}
          </div>
        </aside>
      </div>
    </div>
  );
}
