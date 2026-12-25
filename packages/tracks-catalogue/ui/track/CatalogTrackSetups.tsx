import { useEffect, useMemo, useState, type ComponentType } from "react";
import { useResolveNames } from "@raceiq/client-platform/hooks/catalog-queries";
import { useCatalogTunes, useUserTunes } from "@raceiq/client-platform/hooks/tunes";
import { m } from "@raceiq/client-platform/messages";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { Button } from "@raceiq/client-ui/button";
import { tuneMatchesTrack } from "./track-match";
import { useNavigate, useSearch } from "@tanstack/react-router";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TuneSettings } from "@raceiq/shared/racing/tuning/types";

/** Shows one saved setup's values; the page's route supplies it because the setups feature depends on this one. */
export type SetupSettingsPanelComponent = ComponentType<{ gameId: GameId; settings: Record<string, unknown> }>;

// Normalised community-or-user setup row for the panel list.
interface SetupRow {
  id: string;
  name: string;
  carId: string;
  category: string;
  trackId: string | null;
  bestTracks?: string[];
  description: string;
  settings: unknown;
  sourceLabel: string;
}

// Category → short badge shown in the list row and detail header.
function categoryBadges(): Record<string, { label: string; cls: string }> { return {
  circuit: { label: m.tune_category_circuit().toUpperCase(), cls: "bg-(--tune-category-circuit)/20 text-(--tune-category-circuit)" },
  wet: { label: m.tune_category_wet().toUpperCase(), cls: "bg-(--tune-category-wet)/20 text-(--tune-category-wet)" },
  "low-drag": { label: m.tune_category_low_drag().toUpperCase(), cls: "bg-(--tune-category-low-drag)/20 text-(--tune-category-low-drag)" },
  stable: { label: m.tune_category_stable().toUpperCase(), cls: "bg-(--tune-category-stable)/20 text-(--tune-category-stable)" },
  "track-specific": { label: m.tune_category_track_specific().toUpperCase(), cls: "bg-(--tune-category-track-specific)/20 text-(--tune-category-track-specific)" },
}; }

const isNum = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const fmt = (n: unknown, d = 2) => (isNum(n) ? n.toFixed(d) : "—");


/** Forza's flat TuneSettings rendered in the same grouped grid the F1/ACC
 *  setup detail uses (a labelled value list per section). */
function ForzaSettingsGrid({ s }: { s: Partial<TuneSettings> }) {
  // A row is only emitted when its value is a real number (or present string) —
  // partial user tunes may cover a subset, matching SetupSettingsPanel's skip.
  const num = (v: unknown, unit: string, d = 1): [boolean, string] => [isNum(v), `${fmt(v, d)}${unit}`];
  const groups: { title: string; rows: [string, string][] }[] = [
    {
      title: m.tune_section_tires(),
      rows: rowsOf(
[m.tune_field_front_pressure(), ...num(s.tires?.frontPressure, " bar", 2)],
[m.tune_field_rear_pressure(), ...num(s.tires?.rearPressure, " bar", 2)],
        [m.accsetup_compound(), !!s.tires?.compound, s.tires?.compound ?? ""],
      ),
    },
    {
      title: m.tune_section_gearing(),
      rows: rowsOf([m.tune_field_final_drive(), ...num(s.gearing?.finalDrive, "", 2)], [m.tune_field_top_speed(), ...num(s.gearing?.topSpeedKph, " kph", 0)]),
    },
    {
      title: m.tune_section_alignment(),
      rows: rowsOf(
        [m.f1setup_field_f_camber(), ...num(s.alignment?.frontCamber, "°")],
        [m.f1setup_field_r_camber(), ...num(s.alignment?.rearCamber, "°")],
        [m.f1setup_field_f_toe(), ...num(s.alignment?.frontToe, "°")],
        [m.f1setup_field_r_toe(), ...num(s.alignment?.rearToe, "°")],
[m.tune_field_front_caster(), ...num(s.alignment?.frontCaster, "°")],
      ),
    },
    {
      title: m.tune_section_anti_roll_bars(),
      rows: rowsOf([m.tune_position_front(), ...num(s.antiRollBars?.front, "")], [m.tune_position_rear(), ...num(s.antiRollBars?.rear, "")]),
    },
    {
      title: m.tune_section_springs(),
      rows: rowsOf(
        [m.tune_field_front_rate(), ...num(s.springs?.frontRate, "")],
        [m.tune_field_rear_rate(), ...num(s.springs?.rearRate, "")],
        [m.f1setup_field_f_height(), ...num(s.springs?.frontHeight, "")],
        [m.f1setup_field_r_height(), ...num(s.springs?.rearHeight, "")],
      ),
    },
    {
      title: m.tune_section_damping(),
      rows: rowsOf(
        [m.tune_field_front_rebound(), ...num(s.damping?.frontRebound, "")],
        [m.tune_field_rear_rebound(), ...num(s.damping?.rearRebound, "")],
        [m.tune_field_front_bump(), ...num(s.damping?.frontBump, "")],
        [m.tune_field_rear_bump(), ...num(s.damping?.rearBump, "")],
      ),
    },
    {
      title: m.tune_section_aero(),
      rows: rowsOf([m.tune_field_front_downforce(), ...num(s.aero?.frontDownforce, s.aero?.unit ? ` ${s.aero.unit}` : "", 0)], [m.tune_field_rear_downforce(), ...num(s.aero?.rearDownforce, s.aero?.unit ? ` ${s.aero.unit}` : "", 0)]),
    },
    {
      title: m.tune_section_differential(),
      rows: rowsOf(
        [m.tune_field_rear_accel(), ...num(s.differential?.rearAccel, "%", 0)],
        [m.tune_field_rear_decel(), ...num(s.differential?.rearDecel, "%", 0)],
        [m.tune_field_front_accel(), ...num(s.differential?.frontAccel, "%", 0)],
        [m.tune_field_front_decel(), ...num(s.differential?.frontDecel, "%", 0)],
        [m.tune_field_center_differential(), ...num(s.differential?.center, "%", 0)],
      ),
    },
    {
      title: m.tune_section_brakes(),
      rows: rowsOf([m.tune_field_brake_balance(), ...num(s.brakes?.balance, "%", 0)], [m.tune_field_brake_pressure(), ...num(s.brakes?.pressure, "%", 0)]),
    },
  ].filter((g) => g.rows.length > 0);

  return (
    <div className="w-full columns-1 gap-3 @3xl/workspace:columns-2 @7xl/workspace:columns-3">
      {groups.map((g) => (
        <div key={g.title} className="mb-3 break-inside-avoid rounded-lg bg-app-bg p-3">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-app-accent mb-2">{g.title}</h4>
          <div className="space-y-0">
            {g.rows.map(([label, value]) => (
              <div key={label} className="flex justify-between text-xs gap-2">
                <span className="text-app-text-muted whitespace-nowrap">{label}</span>
                <span className="text-app-text font-mono whitespace-nowrap">{value}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// Keep only rows flagged present; each arg is [label, present, value].
function rowsOf(...entries: [string, boolean, string][]): [string, string][] {
  return entries.filter(([, present]) => present).map(([label, , value]) => [label, value]);
}

/** Master-detail community setups panel for the catalog-driven games (Forza,
 *  AC-EVO). Same shell as the ACC / F1 track setup panels — a filterable,
 *  selectable list on the left and a read-only settings grid on the right —
 *  minus the download/video pieces those games carry (this data has none). */
export function CatalogTrackSetups({ gameId, trackName, trackVariant, trackId, SetupSettingsPanel }: { gameId: GameId; trackName: string; trackVariant: string; trackId: string; SetupSettingsPanel: SetupSettingsPanelComponent }) {
  const search = useSearch({ strict: false }) as { setup?: string };
  const navigate = useNavigate();
  const CATEGORY_BADGE = useMemo(() => categoryBadges(), []);
  const DEFAULT_BADGE = useMemo(() => ({ label: m.catalogtracksetups_setups().toUpperCase(), cls: "bg-app-surface-alt text-app-text-muted" }), []);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filterCar, setFilterCar] = useState("");

  const { data: catalog = [] } = useCatalogTunes();
  const { data: userTunes = [] } = useUserTunes(gameId);

  // Community catalog + user setups, normalised into one row shape (keeping
  // bestTracks, which buildRows drops but Forza's name-based matching needs).
  const rows: SetupRow[] = useMemo(() => {
    const community: SetupRow[] = catalog.map((t) => ({
      id: `community:${t.id}`,
      name: t.name,
      carId: t.carId,
      category: t.category,
      trackId: t.trackId ?? null,
      bestTracks: t.bestTracks,
      description: t.description ?? "",
      settings: t.settings,
      sourceLabel: t.sourceName || m.catalogtracksetups_community(),
    }));
    const mine: SetupRow[] = userTunes.map((t) => ({
      id: `user:${t.id}`,
      name: t.name,
      carId: t.carId,
      category: t.category,
      trackId: t.trackId ?? null,
      description: t.description ?? "",
      settings: t.settings,
      sourceLabel: m.catalogtracksetups_yours(),
    }));
    return [...community, ...mine];
  }, [catalog, userTunes]);

  const track = useMemo(() => ({ id: trackId, name: trackName, variant: trackVariant }), [trackId, trackName, trackVariant]);
  const matched = useMemo(() => rows.filter((t) => tuneMatchesTrack(t, track)), [rows, track]);

  const carIds = useMemo(() => [...new Set(matched.map((t) => t.carId))], [matched]);
  const { data: names } = useResolveNames([], carIds);
  const carName = (id: string) => names?.carNames[id] ?? id;

  const uniqueCars = useMemo(() => [...new Set(matched.map((t) => t.carId))].sort((a, b) => carName(a).localeCompare(carName(b))), [matched, names]);


  const setups = useMemo(() => {
    let s = matched;
    if (filterCar) s = s.filter((t) => t.carId === filterCar);
    return [...s].sort((a, b) => carName(a.carId).localeCompare(carName(b.carId)) || a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  }, [matched, filterCar, names]);

  // Resolve / persist selection via the shared ?setup= url param.
  useEffect(() => {
    if (setups.length === 0) return;
    if (selectedId && setups.some((t) => t.id === selectedId)) return;
    const fromUrl = (search.setup ? setups.find((t) => t.id === search.setup) : undefined) ?? setups[0];
    setSelectedId(fromUrl.id);
  }, [setups, search.setup, selectedId]);

  const selectSetup = (id: string) => {
    setSelectedId(id);
    void navigate({ to: ".", search: (previous: Record<string, unknown>) => ({ ...previous, setup: id }), replace: true } as never);
  };

  const selected = setups.find((t) => t.id === selectedId) ?? setups[0];

  if (setups.length === 0) {
    return <div className="flex-1 flex items-center justify-center text-app-text-dim text-sm text-center px-4">{m.catalogtracksetups_no_setups_yet()}</div>;
  }

  return (
    <div className="flex h-auto flex-col gap-3 overflow-visible @3xl/workspace:h-full @3xl/workspace:flex-row @3xl/workspace:overflow-hidden">
      {/* Left: filter + setup list */}
      <div className="flex min-h-0 w-full shrink-0 flex-col @3xl/workspace:w-[420px]">
        <div className="mb-1.5 flex flex-wrap items-center gap-2">
          <div className="text-app-label text-app-text-muted uppercase tracking-wider shrink-0">
            {m.catalogtracksetups_setups()} ({setups.length})
          </div>
          {uniqueCars.length > 1 && (
            <SearchSelect
              className="w-full @3xl/workspace:ml-auto @3xl/workspace:w-48"
              value={filterCar}
              onChange={setFilterCar}
              placeholder={m.catalog_search_cars_placeholder()}
              options={[{ value: "", label: m.catalog_filter_all_cars() }, ...uniqueCars.map((id) => ({ value: id, label: carName(id) }))]}
            />
          )}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto rounded-lg border border-app-border/20">
          <div className="flex items-center gap-1.5 px-2 py-1 bg-app-surface-alt/50 border-b border-app-border/20 sticky top-0 z-10">
            <span className="text-app-micro text-app-text-dim uppercase w-4 text-right shrink-0">#</span>
            <span className="text-app-micro text-app-text-dim uppercase flex-1">{m.catalogtracksetups_name_car()}</span>
            <span className="text-app-micro text-app-text-dim uppercase text-center">{m.catalogtracksetups_category_short()}</span>
          </div>
          {setups.map((t, i) => {
            const badge = CATEGORY_BADGE[t.category] ?? DEFAULT_BADGE;
            return (
              <Button
                key={t.id}
                type="button"
                onClick={() => selectSetup(t.id)}
                className={`w-full text-left flex items-center gap-1.5 px-2 py-1.5 cursor-pointer border-b border-app-border/10 transition-colors ${
                  selected?.id === t.id ? "bg-app-accent/10" : "hover:bg-app-surface-hover/30"
                }`}
              >
                <span className="text-app-compact text-app-text-dim font-mono w-4 text-right shrink-0">{i + 1}</span>
                <div className="flex-1 min-w-0 flex items-center gap-1">
                  <span className="text-app-compact font-medium text-app-text truncate">{t.name}</span>
                  <span className="text-app-micro text-app-text-dim truncate">({carName(t.carId)})</span>
                </div>
                <span className={`text-app-nano px-1 py-0.5 rounded font-bold shrink-0 ${badge.cls}`} title={t.category}>
                  {badge.label}
                </span>
              </Button>
            );
          })}
        </div>
      </div>

      {/* Right: setup detail */}
      {selected && (
        <div className="flex-1 min-w-0 overflow-y-auto space-y-3">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-app-body font-bold text-app-text">{selected.name}</span>
            <span className="text-app-compact text-app-text-secondary">
              {carName(selected.carId)}
              {selected.sourceLabel && ` · ${selected.sourceLabel}`}
            </span>
          </div>
          {selected.description && <p className="text-xs text-app-text-dim">{selected.description}</p>}
          {gameId === "fm-2023" ? <ForzaSettingsGrid s={selected.settings as TuneSettings} /> : <SetupSettingsPanel gameId={gameId} settings={selected.settings as Record<string, unknown>} />}
        </div>
      )}
    </div>
  );
}
