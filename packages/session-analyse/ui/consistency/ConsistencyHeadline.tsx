import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { ToggleGroup03 } from "@raceiq/client-ui/toggle-group-03";
import type { Against, SessionGaps } from "./gap-model";
import { gapColor, gapText } from "./gap-text";
import type { SessionTrace } from "./session-traces";

const ALL_LAPS = "all";
const MAX_PILLS = 6;

function LapSwitch({ laps, lapId, canAverage, onChange }: { laps: readonly SessionTrace[]; lapId: number | null; canAverage: boolean; onChange: (lapId: number | null) => void }) {
  const isList = laps.length > MAX_PILLS;
  const shared = {
    ariaLabel: m.label_laps(),
    value: lapId == null ? ALL_LAPS : String(lapId),
    options: [
      ...(canAverage ? [{ value: ALL_LAPS, label: m.consistency_all_laps() }] : []),
      ...laps.map(({ lapId: id, lapNumber, lapTime }) => ({ value: String(id), label: isList ? m.time_loss_lap_option({ lap: lapNumber, time: formatLapTime(lapTime) }) : m.analyse_lap_number({ lap: lapNumber }) })),
    ],
  };
  const pick = (value: string) => onChange(value === ALL_LAPS ? null : Number(value));
  if (isList) return <SearchSelect {...shared} onChange={pick} className="h-9 w-52 text-app-detail" />;
  return <div className="max-w-full overflow-x-auto rounded-full"><ToggleGroup03 {...shared} variant="pills" onValueChange={pick} /></div>;
}

function gapSentence(against: Against, lap: SessionTrace | null): string {
  if (!lap) return against === "best" ? m.consistency_average_against_best() : m.consistency_average_against_theoretical();
  return (against === "best" ? m.consistency_lap_against_best : m.consistency_lap_against_theoretical)({ lap: lap.lapNumber });
}

function LapTime({ label, seconds }: { label: string; seconds: number }) {
  return (
    <div>
      <dt className="text-app-detail text-app-text-secondary">{label}</dt>
      <dd className="mt-1 text-app-subtext font-medium tabular-nums text-app-text">{formatLapTime(seconds)}</dd>
    </div>
  );
}

export function ConsistencyHeadline({ against, onAgainstChange, hasTheoretical, lap, onLapChange, gaps, lapTime }: {
  against: Against;
  onAgainstChange: (against: Against) => void;
  hasTheoretical: boolean;
  /** Null for the average of all laps. */
  lap: SessionTrace | null;
  onLapChange: (lapId: number | null) => void;
  gaps: SessionGaps;
  /** Time of the chosen lap or of the average. */
  lapTime: number;
}) {
  const { reference, laps, averaged } = gaps;
  const gapS = lapTime - reference.lapTime;
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
      <div className="flex max-w-full min-w-0 flex-wrap gap-2">
        <ToggleGroup03 variant="pills" ariaLabel={m.consistency_compare_with()} value={against} onValueChange={(value) => onAgainstChange(value as Against)}
          options={[{ value: "best", label: m.recap_best_lap() }, ...(hasTheoretical ? [{ value: "theoretical", label: m.recap_theoretical_best() }] : [])]} />
        <LapSwitch laps={laps.map(({ trace }) => trace)} lapId={lap?.lapId ?? null} canAverage={averaged.length > 0} onChange={onLapChange} />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <span data-testid="consistency-gap" className="text-app-instrument-value leading-none" style={{ color: gapColor(gapS) }}><DotNumber value={gapText(gapS)} /></span>
        <p className="text-app-subtext font-medium text-app-text">{gapSentence(against, lap)}</p>
      </div>
      <dl className="flex gap-6 @6xl/workspace:ml-auto">
        <LapTime label={against === "best" ? m.consistency_best_lap_number({ lap: reference.lapNumber }) : m.recap_theoretical_best()} seconds={reference.lapTime} />
        <LapTime label={lap ? m.analyse_lap_number({ lap: lap.lapNumber }) : m.strategy_average_lap()} seconds={lapTime} />
      </dl>
    </div>
  );
}
