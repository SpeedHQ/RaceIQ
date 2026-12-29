import { cn } from "@raceiq/frontend-pure/class-names";
import type { OverlayCompetitor, OverlayData } from "../../lib/streaming-data";
import { DASH, OverlayNotice, OverlayPanel } from "../overlay-ui";
import { m } from "@raceiq/client-platform/messages";

const ROW_COLUMNS = {
  gaps: "grid-cols-[1.5rem_minmax(0,1fr)_4.5rem_4.5rem]",
  order: "grid-cols-[1.5rem_minmax(0,1fr)]",
} as const;

function gapText(seconds: number | undefined): string {
  return seconds === undefined ? DASH : `+${seconds.toFixed(3)}`;
}

const ROW_TONE = {
  player: { row: "bg-app-selected", position: "text-app-accent", name: "text-app-accent" },
  field: { row: "", position: "text-app-text-muted", name: "text-app-text" },
} as const;

function intervalToAhead(row: OverlayCompetitor, ahead: OverlayCompetitor | undefined): number | undefined {
  if (ahead?.position !== row.position - 1 || row.gapToLeaderS === undefined || ahead.gapToLeaderS === undefined) return undefined;
  return row.gapToLeaderS - ahead.gapToLeaderS;
}

function GapCells({ row, ahead }: { row: OverlayCompetitor; ahead: OverlayCompetitor | undefined }) {
  if (row.position === 1) {
    return (
      <>
        <span />
        <span className="text-right"><span className="text-app-label text-app-text-muted">{m.streaming_leader()}</span></span>
      </>
    );
  }
  return (
    <>
      <span className="text-right tabular-nums text-app-text-secondary">{gapText(intervalToAhead(row, ahead))}</span>
      <span className="text-right tabular-nums text-app-text">{gapText(row.gapToLeaderS)}</span>
    </>
  );
}

function CompetitorRow({ row, ahead, showGaps }: { row: OverlayCompetitor; ahead: OverlayCompetitor | undefined; showGaps: boolean }) {
  const tone = row.isPlayer ? ROW_TONE.player : ROW_TONE.field;
  return (
    <div className={cn("grid h-9 items-center gap-3 px-3.5 text-app-detail", showGaps ? ROW_COLUMNS.gaps : ROW_COLUMNS.order, tone.row)}>
      <span className={cn("font-semibold tabular-nums", tone.position)}>{row.position}</span>
      <span className={cn("truncate font-semibold", tone.name)}>{row.name || DASH}</span>
      {showGaps && <GapCells row={row} ahead={ahead} />}
    </div>
  );
}

export function RaceOrderWidget({ data, nearby }: { data: OverlayData; nearby: boolean }) {
  const rows = nearby ? data.nearby : data.standings;
  const showGaps = data.standings.some((row) => row.gapToLeaderS !== undefined);
  const meta = data.racePosition === undefined ? undefined : `P${data.racePosition}${data.standings.length ? `/${data.standings.length}` : ""}`;
  return (
    <OverlayPanel title={nearby ? m.streaming_nearby_title() : m.streaming_standings_title()} meta={meta} bodyClassName="flex flex-col">
      {data.raceDataStatus === "unsupported" ? <OverlayNotice>{m.streaming_unavailable_game()}</OverlayNotice>
        : data.raceDataStatus === "waiting" || rows.length === 0 ? <OverlayNotice>{m.streaming_waiting_race()}</OverlayNotice>
          : <>
            <div className={cn("grid h-6 shrink-0 items-center gap-3 px-3.5 text-app-label text-app-text-muted", showGaps ? ROW_COLUMNS.gaps : ROW_COLUMNS.order)}>
              <span>{m.f1grid_header_position()}</span>
              <span>{m.streaming_driver()}</span>
              {showGaps && <span className="text-right">{m.streaming_interval()}</span>}
              {showGaps && <span className="text-right">{m.streaming_gap()}</span>}
            </div>
            {rows.map((row, index) => <CompetitorRow key={row.sourceIndex} row={row} ahead={rows[index - 1]} showGaps={showGaps} />)}
          </>}
    </OverlayPanel>
  );
}
