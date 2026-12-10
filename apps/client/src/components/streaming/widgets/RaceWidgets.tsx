import { cn } from "@raceiq/frontend-pure/class-names";
import type { OverlayCompetitor, OverlayData } from "@/lib/streaming-data";
import { m } from "@/paraglide/messages";
import { DASH, OverlayNotice, OverlayPanel } from "../overlay-ui";

const ROW_COLUMNS = "grid-cols-[2.25rem_minmax(0,1fr)_4.5rem_4.5rem]";

function gapText(seconds: number | undefined): string {
  return seconds === undefined ? DASH : `+${seconds.toFixed(3)}`;
}

function CompetitorRow({ row, ahead }: { row: OverlayCompetitor; ahead: OverlayCompetitor | undefined }) {
  const leader = row.position === 1;
  const interval = !leader && ahead?.position === row.position - 1 && row.gapToLeaderS !== undefined && ahead.gapToLeaderS !== undefined
    ? row.gapToLeaderS - ahead.gapToLeaderS
    : undefined;
  return (
    <div className={cn("grid h-9 items-center gap-3 border-b border-app-border/60 pr-3 text-app-detail", ROW_COLUMNS, row.isPlayer ? "bg-app-surface-alt" : "bg-app-bg")}>
      <span className={cn("flex h-full items-center justify-center font-mono font-bold tabular-nums", row.isPlayer ? "bg-app-accent text-app-on-filled" : "bg-app-surface text-app-text")}>{row.position}</span>
      <span className={cn("truncate font-semibold", row.isPlayer ? "text-app-accent" : "text-app-text")}>{row.name || DASH}</span>
      <span className="text-right font-mono tabular-nums text-app-text-secondary">{leader ? "" : gapText(interval)}</span>
      <span className="text-right font-mono tabular-nums text-app-text">{leader ? <span className="font-sans text-app-label font-semibold uppercase text-app-text-muted">{m.streaming_leader()}</span> : gapText(row.gapToLeaderS)}</span>
    </div>
  );
}

export function RaceOrderWidget({ data, nearby }: { data: OverlayData; nearby: boolean }) {
  const rows = nearby ? data.nearby : data.standings;
  const meta = data.racePosition === undefined ? undefined : `P${data.racePosition}${data.standings.length ? `/${data.standings.length}` : ""}`;
  return (
    <OverlayPanel title={nearby ? m.streaming_nearby_title() : m.streaming_standings_title()} meta={meta} bodyClassName="flex flex-col">
      {data.raceDataStatus === "unsupported" ? <OverlayNotice>{m.streaming_unavailable_game()}</OverlayNotice>
        : data.raceDataStatus === "waiting" || rows.length === 0 ? <OverlayNotice>{m.streaming_waiting_race()}</OverlayNotice>
          : <>
            <div className={cn("grid h-6 shrink-0 items-center gap-3 border-b border-app-border pr-3 text-app-caption font-semibold uppercase tracking-(--tracking-app-label) text-app-text-muted", ROW_COLUMNS)}>
              <span className="text-center">{m.f1grid_header_position()}</span>
              <span>{m.streaming_driver()}</span>
              <span className="text-right">{m.streaming_interval()}</span>
              <span className="text-right">{m.streaming_gap()}</span>
            </div>
            {rows.map((row, index) => <CompetitorRow key={row.sourceIndex} row={row} ahead={rows[index - 1]} />)}
          </>}
    </OverlayPanel>
  );
}
