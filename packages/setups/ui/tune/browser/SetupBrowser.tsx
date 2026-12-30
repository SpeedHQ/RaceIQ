import { type ReactNode, useMemo, useRef, useState } from "react";
import { m } from "@raceiq/client-platform/messages";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { ToggleGroup03 } from "@raceiq/client-ui/toggle-group-03";
import type { GameId } from "@raceiq/shared/games/ids";
import { CarColumn, groupByCar } from "./CarColumn";
import { SetupColumn } from "./SetupColumn";
import { SetupCompare } from "./SetupCompare";
import { type SetupActions, SetupDetails, type SetupSettingsProps } from "./SetupDetails";
import { MAX_COMPARED } from "./SetupLetter";
import { CARD, FILTER_PILL, PAGE_PILL, PRESSABLE, PRIMARY_PILL } from "./styles";
import type { SourceTab, TuneRow } from "./types";

export interface SetupBrowserProps extends SetupActions, SetupSettingsProps {
  gameId: GameId;
  rows: TuneRow[];
  carNames: Record<string, string>;
  trackNames: Record<string, string>;
  trackOptions: Array<{ value: string; label: string }>;
  carOptions: Array<{ value: string; label: string }>;
  /** One source needs no choice, so its control is left out. */
  sources: SourceTab[];
  /** Drawn after the settings of the selected setup. */
  renderChart?: (row: TuneRow) => ReactNode;
  onNewTune?: () => void;
  onImportFile?: (file: File) => void;
  importing?: boolean;
  onRefresh?: () => void;
  refreshing?: boolean;
  /** Told about the chosen track, "" for any. */
  onTrackChange?: (trackId: string) => void;
  /** Further filters beside track and car. */
  filterExtra?: ReactNode;
  /** Further links and buttons beside import and new setup. */
  headerExtra?: ReactNode;
  /** Shown above the columns, e.g. why nothing is listed. */
  notice?: ReactNode;
}

interface RowFilters {
  track: string;
  car: string;
  source: SourceTab["key"];
  search: string;
}

function matchesFilters(row: TuneRow, { track, car, source, search }: RowFilters): boolean {
  if (track && row.trackId !== track) return false;
  if (car && row.carId !== car) return false;
  if (source !== "all" && row.source !== source) return false;
  return !search || row.name.toLowerCase().includes(search) || row.author.toLowerCase().includes(search);
}

function fasterFirst(a: TuneRow, b: TuneRow): number {
  if (a.lapTimeSec === b.lapTimeSec) return 0;
  return (a.lapTimeSec ?? Infinity) - (b.lapTimeSec ?? Infinity);
}

function visibleRows(rows: readonly TuneRow[], filters: RowFilters): TuneRow[] {
  const search = filters.search.trim().toLowerCase();
  const visible = rows.filter((row) => matchesFilters(row, { ...filters, search }));
  return filters.track ? visible.sort(fasterFirst) : visible;
}

function ImportControl({ onImportFile, importing }: { onImportFile: (file: File) => void; importing?: boolean }) {
  const importInputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={importInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onImportFile(file);
          e.target.value = "";
        }}
      />
      <button type="button" className={PAGE_PILL} onClick={() => importInputRef.current?.click()} disabled={importing}>
        {importing ? m.setup_importing() : m.setup_import_button()}
      </button>
    </>
  );
}

function PageHeader({ filters, onFilter, ...props }: SetupBrowserProps & { filters: RowFilters; onFilter: (change: Partial<RowFilters>) => void }) {
  const { sources } = props;
  const pickTrack = (value: string) => {
    const track = value === "any" ? "" : value;
    onFilter({ track });
    props.onTrackChange?.(track);
  };
  return (
    <header className="flex flex-wrap items-center gap-[10px]">
      <h1 className="mr-1 text-logbook-heading leading-[1.2] font-semibold tracking-logbook-heading">{m.tab_setups()}</h1>
      {sources.length > 1 && (
        <div className="min-w-0 max-w-full overflow-x-auto">
          <ToggleGroup03
            variant="pills"
            ariaLabel={m.browser_source()}
            value={filters.source}
            onValueChange={(value) => {
              const source = sources.find((item) => item.key === value);
              if (source) onFilter({ source: source.key });
            }}
            options={sources.map((item) => ({ value: item.key, label: item.label }))}
          />
        </div>
      )}
      <input
        type="search"
        value={filters.search}
        onChange={(event) => onFilter({ search: event.target.value })}
        placeholder={m.setup_search_name_author()}
        aria-label={m.setup_search_name_author()}
        className={`h-[38px] w-[220px] min-w-0 rounded-full bg-app-card px-4 placeholder:text-app-text-muted hover:bg-app-card-raised @max-[585px]/workspace:w-full ${PRESSABLE} cursor-text`}
      />
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-[10px] @max-[585px]/workspace:w-full @min-[1000px]/workspace:ml-auto">
        <SearchSelect className={FILTER_PILL} value={filters.track} options={props.trackOptions} onChange={pickTrack} ariaLabel={m.label_track()} placeholder={m.setup_any_track()} />
        <SearchSelect className={FILTER_PILL} value={filters.car} options={props.carOptions} onChange={(value) => onFilter({ car: value === "any" ? "" : value })} ariaLabel={m.label_car()} placeholder={m.setup_any_car()} />
        {props.filterExtra}
        {props.onRefresh && (
          <button type="button" className={PAGE_PILL} onClick={props.onRefresh} disabled={props.refreshing}>
            {props.refreshing ? m.setup_refreshing() : m.setup_refresh_button()}
          </button>
        )}
        {props.headerExtra}
        {props.onImportFile && <ImportControl onImportFile={props.onImportFile} importing={props.importing} />}
        {props.onNewTune && <button type="button" className={PRIMARY_PILL} onClick={props.onNewTune}>{m.setup_new_tune()}</button>}
      </div>
    </header>
  );
}

/** What is selected, corrected for setups that have been filtered out, deleted or refreshed away. */
function useSelection(visible: readonly TuneRow[], carNames: Record<string, string>) {
  const cars = useMemo(() => groupByCar(visible, carNames), [visible, carNames]);
  const [carId, setCarId] = useState<string | null>(null);
  const [setupKey, setSetupKey] = useState<string | null>(null);
  const [pickedKeys, setPickedKeys] = useState<readonly string[] | null>(null);
  const [page, setPage] = useState(0);

  const car = cars.find((group) => group.carId === carId) ?? cars[0];
  const setup = car?.rows.find((row) => row.key === setupKey) ?? car?.rows[0];
  const compared = pickedKeys && car && car.rows.length > 1
    ? pickedKeys.flatMap((key) => car.rows.find((row) => row.key === key) ?? [])
    : null;

  const select = (key: string) => {
    setCarId(car!.carId);
    setSetupKey(key);
  };
  return {
    cars, car, setup, compared, page, setPage, select,
    pickCar: (id: string) => {
      if (id === car?.carId) return;
      setCarId(id);
      setSetupKey(null);
      setPage(0);
      setPickedKeys((keys) => keys && []);
    },
    toggleCompare: () => {
      setCarId(car!.carId);
      setPickedKeys(compared ? null : setup!.error ? [] : [setup!.key]);
    },
    togglePick: (key: string) => {
      const keys = compared!.map((row) => row.key);
      if (keys.includes(key)) setPickedKeys(keys.filter((picked) => picked !== key));
      else if (keys.length < MAX_COMPARED) setPickedKeys([...keys, key]);
    },
  };
}

/** Cars, their setups, and the selected setup or a comparison: one layout for every game. */
export function SetupBrowser(props: SetupBrowserProps) {
  const { gameId, rows, carNames, trackNames, settings, onExplain } = props;
  const [filters, setFilters] = useState<RowFilters>({ track: "", car: "", source: "all", search: "" });
  const visible = useMemo(() => visibleRows(rows, filters), [rows, filters]);
  const { cars, car, setup, compared, page, setPage, select, pickCar, toggleCompare, togglePick } = useSelection(visible, carNames);

  return (
    <div className="flex min-w-0 flex-col gap-[14px] px-7 pt-6 pb-[14px] text-app-subtext leading-[1.45] text-app-text tabular-nums @max-[585px]/workspace:px-4 @min-[1000px]/workspace:h-[100cqh] @min-[1000px]/workspace:min-h-[480px]">
      <PageHeader
        {...props}
        filters={filters}
        onFilter={(change) => {
          setFilters((current) => ({ ...current, ...change }));
          setPage(0);
        }}
      />
      {props.notice}
      {car && setup ? (
        <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-[14px] @min-[1000px]/workspace:grid-cols-[232px_340px_minmax(0,1fr)] @min-[1000px]/workspace:grid-rows-[minmax(0,1fr)]">
          <CarColumn gameId={gameId} cars={cars} selectedId={car.carId} onSelect={pickCar} />
          <SetupColumn
            gameId={gameId}
            rows={car.rows}
            trackNames={trackNames}
            selectedKey={setup.key}
            picks={compared && compared.map((row) => row.key)}
            page={page}
            onPage={setPage}
            onSelect={select}
            onPick={togglePick}
            onToggleCompare={toggleCompare}
          />
          {compared
            ? <SetupCompare rows={compared} trackNames={trackNames} settings={settings} onExplain={onExplain} onRemove={togglePick} />
            : (
              <SetupDetails
                key={setup.key}
                row={setup}
                carName={car.name}
                trackNames={trackNames}
                settings={settings}
                onExplain={onExplain}
                renderChart={props.renderChart}
                onClone={props.onClone}
                onEdit={props.onEdit}
                onDelete={props.onDelete}
                onDuplicate={props.onDuplicate}
                isDuplicating={props.isDuplicating}
                renderStatus={props.renderStatus}
                renderAction={props.renderAction}
              />
            )}
        </div>
      ) : <p className={`px-[22px] py-10 text-center text-app-text-muted ${CARD}`}>{m.setup_no_matches()}</p>}
    </div>
  );
}
