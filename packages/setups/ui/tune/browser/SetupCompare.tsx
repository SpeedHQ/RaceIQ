import { useState } from "react";
import { XIcon } from "lucide-react";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { compareSettings, type SetupComparison } from "./compare-settings";
import { joinFacts, lapCountLabel, trackLabel } from "./row-text";
import type { SetupSettingsProps } from "./SetupDetails";
import { SetupLetter, setupLetter, setupLetterColor } from "./SetupLetter";
import { SettingName, SettingsStatus } from "./SettingsStatus";
import { CARD, CARD_PILL, PRESSABLE, QUIET } from "./styles";
import type { TuneRow } from "./types";
import { type LoadedSettings, useSetupSettings } from "./use-setup-settings";

function lapSummary(row: TuneRow): string | null {
  if (!row.lapStats) return row.lapTimeRaw;
  const best = row.lapStats.tracks.length === 1 ? row.lapStats.tracks[0]!.bestLapTime : null;
  return joinFacts([best !== null && formatLapTime(best), lapCountLabel(row.lapStats.lapCount)]);
}

function ComparedSetup({ row, index, trackName, settings, onRemove }: { row: TuneRow; index: number; trackName: string; settings: LoadedSettings; onRemove: () => void }) {
  return (
    <article aria-label={row.name} className="min-w-0 rounded-2xl bg-app-card-raised px-4 py-3">
      <div className="flex items-center gap-2">
        <SetupLetter index={index} />
        <b className="min-w-0 flex-1 truncate font-semibold" title={row.name}>{row.name}</b>
        <button type="button" aria-label={m.setup_compare_remove({ name: row.name })} className={`-mr-1 grid size-7 shrink-0 place-items-center rounded-full text-app-text-muted hover:bg-app-selected hover:text-app-text ${PRESSABLE}`} onClick={onRemove}>
          <XIcon aria-hidden="true" className="size-4" />
        </button>
      </div>
      <p className={`mt-1 truncate ${QUIET}`}>{trackName}</p>
      <p className={QUIET}>{lapSummary(row)}</p>
      <div className={`mt-1 empty:hidden ${QUIET}`}><SettingsStatus settings={settings} /></div>
    </article>
  );
}

function ComparisonGroup({ group, setupCount, onExplain }: { group: SetupComparison["groups"][number]; setupCount: number; onExplain?: (helpId: string) => void }) {
  const showDelta = setupCount === 2;
  return (
    <div className="break-inside-avoid pb-5">
      <table className="w-full table-fixed border-collapse">
        <thead>
          <tr className="border-b border-app-border">
            <th scope="col" className="w-[40%] py-2 text-left font-semibold [overflow-wrap:anywhere]">{group.title}</th>
            {Array.from({ length: setupCount }, (_, index) => <th key={index} scope="col" className={`py-2 pl-2 text-right font-bold ${setupLetterColor(index)}`}>{setupLetter(index)}</th>)}
            {showDelta && <th scope="col" className={`py-2 pl-2 text-right font-medium ${QUIET}`}>B − A</th>}
          </tr>
        </thead>
        <tbody>
          {group.rows.map((row) => (
            <tr key={row.key} className="align-baseline">
              <th scope="row" className="py-[3px] text-left font-normal text-app-text-secondary [overflow-wrap:anywhere]">
                <SettingName label={row.label} helpId={row.helpId} onExplain={onExplain} />
                {row.unit && <span className="text-app-label text-app-text-muted"> {row.unit}</span>}
              </th>
              {row.values.map((value, index) => (
                <td key={index} data-same={row.same[index]} className={`py-[3px] pl-2 text-right [overflow-wrap:anywhere] ${row.same[index] ? "text-app-text-dim" : "font-semibold"}`}>{value ?? "—"}</td>
              ))}
              {showDelta && <td className="py-[3px] pl-2 text-right font-semibold text-app-accent">{row.delta}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Comparison({ comparison: { groups, settingCount, differenceCount }, setupCount, onExplain }: { comparison: SetupComparison; setupCount: number; onExplain?: (helpId: string) => void }) {
  const [differencesOnly, setDifferencesOnly] = useState(false);
  const shown = differencesOnly
    ? groups.map((group) => ({ ...group, rows: group.rows.filter(({ different }) => different) })).filter(({ rows }) => rows.length > 0)
    : groups;
  return (
    <>
      <div className="mt-6 mb-3 flex flex-wrap items-center justify-between gap-3">
        <p className="flex flex-wrap items-baseline gap-x-3 text-app-text-secondary">
          <DotNumber value={String(differenceCount)} className="text-logbook-title text-app-text" />
          <span>{differenceCount === 1 ? m.setup_compare_difference_one({ count: settingCount }) : m.setup_compare_differences({ count: settingCount })}</span>
        </p>
        <button type="button" className={CARD_PILL} aria-pressed={differencesOnly} onClick={() => setDifferencesOnly((only) => !only)}>{m.setup_compare_differences_only()}</button>
      </div>
      <div className="columns-1 gap-x-9 @min-[720px]/setup:columns-2">
        {shown.map((group) => <ComparisonGroup key={group.title} group={group} setupCount={setupCount} onExplain={onExplain} />)}
      </div>
    </>
  );
}

const CARD_COLUMNS = { 3: "@min-[720px]/setup:grid-cols-3", 4: "@min-[720px]/setup:grid-cols-4" } as const;

/** Two to four setups of one car side by side. */
export function SetupCompare({ rows, trackNames, settings: source, onExplain, onRemove }: { rows: readonly TuneRow[]; trackNames: Record<string, string>; onRemove: (key: string) => void } & SetupSettingsProps) {
  const settings = useSetupSettings(rows, source);
  const loaded = settings.flatMap((entry) => (entry.state === "ready" ? [entry.groups] : []));
  return (
    <section aria-label={m.setup_compared()} className={`[container:setup_/_inline-size] px-[22px] pt-5 pb-6 [scrollbar-width:thin] @min-[1000px]/workspace:overflow-y-auto ${CARD}`}>
      <div className={`grid grid-cols-[repeat(2,minmax(0,1fr))] gap-[10px] @max-[420px]/setup:grid-cols-[minmax(0,1fr)] ${rows.length > 2 ? CARD_COLUMNS[rows.length as 3 | 4] : ""}`}>
        {rows.map((row, index) => (
          <ComparedSetup key={row.key} row={row} index={index} trackName={trackLabel(row, trackNames)} settings={settings[index]!} onRemove={() => onRemove(row.key)} />
        ))}
      </div>
      {rows.length < 2 && <p className="mt-4 text-app-text-muted">{m.setup_compare_hint()}</p>}
      {rows.length >= 2 && loaded.length === rows.length && <Comparison comparison={compareSettings(loaded)} setupCount={rows.length} onExplain={onExplain} />}
    </section>
  );
}
