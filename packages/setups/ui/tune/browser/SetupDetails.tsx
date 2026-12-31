import type { ReactNode } from "react";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import type { TuneLapStats } from "@raceiq/shared/racing/tuning/types";
import { DeleteSetupButton } from "./DeleteSetupButton";
import { authorLabel, categoryLabel, joinFacts, lapCountLabel, sectorTimeLabel, trackLabel } from "./row-text";
import { SettingName, SettingsStatus } from "./SettingsStatus";
import { CARD, CARD_PILL, PRIMARY_PILL, QUIET } from "./styles";
import type { SettingsSource, SetupSettingGroup, TuneRow } from "./types";
import { useSetupSettings } from "./use-setup-settings";

export interface SetupActions {
  onClone?: (row: TuneRow) => void;
  onEdit?: (row: TuneRow) => void;
  onDelete?: (row: TuneRow) => Promise<void>;
  onDuplicate?: (row: TuneRow) => void;
  isDuplicating?: boolean;
  /** Whether the game can use the setup. */
  renderStatus?: (row: TuneRow) => ReactNode;
  /** Further buttons and links beside the common ones. */
  renderAction?: (row: TuneRow) => ReactNode;
}

export interface SetupSettingsProps {
  settings: SettingsSource;
  /** Opens the guide entry a setting names. */
  onExplain?: (helpId: string) => void;
}

type TrackLaps = TuneLapStats["tracks"][number];

function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className={QUIET}>{label}</dt>
      <dd className="text-app-title font-semibold">{children}</dd>
    </div>
  );
}

function FastestLap({ laps, trackName }: { laps: TrackLaps; trackName: string | null }) {
  return (
    <div className="mt-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <p className={`mb-1 ${QUIET}`}>{trackName === null ? m.setup_fastest_lap() : m.setup_fastest_lap_track({ track: trackName })}</p>
        {laps.bestLapTime === null
          ? <p className="text-app-title font-semibold">{m.logbook_no_valid_lap()}</p>
          : <p className="text-logbook-figure leading-[1.1] font-semibold tracking-logbook-figure"><DotNumber value={formatLapTime(laps.bestLapTime)} /></p>}
      </div>
      <dl className="flex flex-wrap gap-x-[26px] gap-y-2">
        {laps.sectorTimes?.map((time, index) => <Figure key={index} label={m.review_sector({ sector: index + 1 })}>{sectorTimeLabel(time)}</Figure>)}
        <Figure label={m.label_laps()}>{laps.lapCount}</Figure>
      </dl>
    </div>
  );
}

function OtherTrackLaps({ laps, trackName }: { laps: TrackLaps; trackName: string }) {
  return (
    <li className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 border-t border-app-border py-2">
      <span className="min-w-0 flex-1 basis-40 text-app-text-secondary">{trackName}</span>
      {laps.sectorTimes && <span className={QUIET}>{laps.sectorTimes.map(sectorTimeLabel).join(" · ")}</span>}
      <b className="font-semibold">{laps.bestLapTime === null ? m.logbook_no_valid_lap() : formatLapTime(laps.bestLapTime)}</b>
      <span className={QUIET}>{lapCountLabel(laps.lapCount)}</span>
    </li>
  );
}

function YourLaps({ stats, trackNames }: { stats: TuneLapStats; trackNames: Record<string, string> }) {
  const main = stats.tracks.find(({ bestLapTime }) => bestLapTime !== null) ?? stats.tracks[0];
  if (!main) return <p className="mt-4 text-app-text-muted">{m.review_no_laps_yet()}</p>;
  const nameOf = (laps: TrackLaps) => trackNames[laps.trackId] ?? laps.trackId;
  const others = stats.tracks.filter((laps) => laps !== main);
  return (
    <>
      <FastestLap laps={main} trackName={others.length > 0 ? nameOf(main) : null} />
      {others.length > 0 && <ul className="mt-4">{others.map((laps) => <OtherTrackLaps key={laps.trackId} laps={laps} trackName={nameOf(laps)} />)}</ul>}
    </>
  );
}

function SettingGroup({ group, onExplain }: { group: SetupSettingGroup; onExplain?: (helpId: string) => void }) {
  return (
    <section className="break-inside-avoid pb-5">
      <h3 className="mb-1 font-semibold">{group.title}</h3>
      <dl>
        {group.rows.map(({ label, value, unit, helpId }, index) => (
          <div key={index} className="flex justify-between gap-3 py-[3px]">
            <dt className="text-app-text-secondary"><SettingName label={label} helpId={helpId} onExplain={onExplain} /></dt>
            <dd className="min-w-0 text-right font-medium [overflow-wrap:anywhere]">{unit ? `${value} ${unit}` : value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function CommonActions({ row, onClone, onEdit, onDelete, onDuplicate, isDuplicating }: { row: TuneRow } & SetupActions) {
  if (row.source === "community") {
    return onClone ? <button type="button" className={PRIMARY_PILL} onClick={() => onClone(row)}>{m.browser_clone_garage()}</button> : null;
  }
  return (
    <>
      {onEdit && <button type="button" className={PRIMARY_PILL} onClick={() => onEdit(row)}>{m.common_edit()}</button>}
      {onDuplicate && <button type="button" className={CARD_PILL} disabled={isDuplicating} onClick={() => onDuplicate(row)}>{m.tune_duplicate()}</button>}
      {onDelete && <DeleteSetupButton row={row} onDelete={onDelete} />}
    </>
  );
}

export function SetupDetails({ row, carName, trackNames, settings: source, onExplain, renderChart, ...actions }: {
  row: TuneRow;
  carName: string;
  trackNames: Record<string, string>;
  renderChart?: (row: TuneRow) => ReactNode;
} & SetupSettingsProps & SetupActions) {
  return (
    <section aria-label={m.setup_details()} className={`[container:setup_/_inline-size] px-[22px] pt-5 pb-6 [scrollbar-width:thin] @min-[1000px]/workspace:overflow-y-auto ${CARD}`}>
      <h2 className="text-logbook-title-compact leading-[1.2] font-semibold tracking-logbook-title [overflow-wrap:anywhere]">{row.name}</h2>
      <p className="mt-1 text-app-text-muted">
        {joinFacts([authorLabel(row), carName, trackLabel(row, trackNames), categoryLabel(row.category), row.lapStats ? null : row.lapTimeRaw, ...(row.facts ?? [])])}
      </p>
      {row.lapStats && <YourLaps stats={row.lapStats} trackNames={trackNames} />}
      {row.description && <p className="mt-4 max-w-[62ch] whitespace-pre-line text-app-text-secondary [overflow-wrap:anywhere]">{row.description}</p>}
      {actions.renderStatus && <div className="mt-4 empty:hidden">{actions.renderStatus(row)}</div>}
      {row.error
        ? <p role="alert" className="mt-4 text-app-text-secondary [overflow-wrap:anywhere]">{row.error}</p>
        : (
          <>
            <div className="mt-4 flex flex-wrap items-center gap-2 empty:hidden">
              <CommonActions row={row} {...actions} />
              {actions.renderAction?.(row)}
            </div>
            <SettingColumns row={row} settings={source} onExplain={onExplain} chart={renderChart?.(row)} />
          </>
        )}
    </section>
  );
}

function SettingColumns({ row, settings: source, onExplain, chart }: { row: TuneRow; chart: ReactNode } & SetupSettingsProps) {
  const settings = useSetupSettings([row], source)[0]!;
  return (
    <div className="mt-5">
      <SettingsStatus settings={settings} />
      {settings.state === "ready" && settings.groups.length > 0 && (
        <div className="columns-1 gap-x-[30px] @min-[560px]/setup:columns-2 @min-[1100px]/setup:columns-3">
          {settings.groups.map((group) => <SettingGroup key={group.title} group={group} onExplain={onExplain} />)}
          {chart && <div className="break-inside-avoid pb-5">{chart}</div>}
        </div>
      )}
    </div>
  );
}
