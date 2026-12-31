import { hasTrackMap, TrackThumb } from "@/components/logbook/TrackMaps";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { ProcessingStatus } from "@raceiq/client-ui/ProcessingStatus";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ChatLapSummary, ChatRow } from "@raceiq/shared/integrations/ai/chat-list";
import type { TrackInfo } from "@raceiq/shared/racing/tracks/track-info";
import { chatOrigin, chatSubject, chatTitle } from "./chat-rows";
import { LIST_BUTTON, MAIN_PILL } from "./styles";

const OUTLINE = "row-span-4 h-16 w-[76px] @min-[1180px]/workspace:mb-[18px] @min-[1180px]/workspace:h-[clamp(150px,24cqh,300px)] @min-[1180px]/workspace:w-full [&>path]:[stroke-width:2px] [&>path]:[vector-effect:non-scaling-stroke] @min-[1180px]/workspace:[&>path]:[stroke-width:4px]";
const LAP_BADGES = [["A", "bg-comparison-lap-a"], ["B", "bg-comparison-lap-b"]] as const;

function LapEntry({ lap, badge, onRefresh }: { lap?: ChatLapSummary; badge?: (typeof LAP_BADGES)[number]; onRefresh: () => void }) {
  return (
    <div className="mt-2 @min-[1180px]/workspace:mt-4">
      <p className="flex items-center gap-2 text-app-detail text-app-text-muted">
        {badge && <span className={`grid size-5 shrink-0 place-items-center rounded-full text-app-compact font-bold text-app-on-filled ${badge[1]}`}>{badge[0]}</span>}
        {lap ? m.analyse_lap_number({ lap: String(lap.lapNumber) }) : m.chats_lap_deleted()}
        {lap && !lap.isValid && <span className="text-status-danger">{m.sessions_lap_invalid()}</span>}
      </p>
      {lap && (
        <>
          <DotNumber value={formatLapTime(lap.lapTime)} className="mt-1.5 text-app-visualization-value text-app-text @min-[1180px]/workspace:my-2 @min-[1180px]/workspace:text-app-visualization-emphasis" />
          <p className="hidden @min-[1180px]/workspace:block">{lap.carName}</p>
          <ProcessingStatus processing={lap.processing} onRefresh={onRefresh} className="mt-1" />
        </>
      )}
    </div>
  );
}

function openLabel({ type, laps }: ChatRow): string {
  if (type === "tune") return m.chats_open_experiment();
  return type === "compare" ? m.chats_open_comparison() : m.chats_open_lap({ lap: String(laps[0]?.lapNumber) });
}

/** What the chat is about: its track, laps or experiment, and the way back to where it was held. */
export function ChatLapCard({ gameId, row, track, onOpen, onRefresh }: { gameId: GameId; row: ChatRow; track?: TrackInfo; onOpen: () => void; onRefresh: () => void }) {
  const { tune } = row;
  const hasMap = hasTrackMap(track);
  const canBeOpened = tune || row.laps.length > 0;
  return (
    <section className="shrink-0 rounded-app-card bg-app-card p-4 text-app-subtext text-app-text @max-[767px]/workspace:px-3.5 @max-[767px]/workspace:py-3 @min-[1180px]/workspace:p-5">
      <div className={hasMap ? "grid grid-cols-[76px_minmax(0,1fr)] gap-x-3.5 @min-[1180px]/workspace:block" : ""}>
        {hasMap && <TrackThumb gameId={gameId} track={track} width={320} height={220} strokeWidth={4} className={OUTLINE} />}
        <div className="min-w-0">
          <h2 className="text-app-title leading-tight font-semibold tracking-tight wrap-anywhere">{row.trackName || chatSubject(row)}</h2>
          {tune ? (
            <dl className="grid gap-1.5 pt-1.5 @min-[1180px]/workspace:gap-2.5 @min-[1180px]/workspace:pt-3.5">
              {[[m.overlays_experiment_title(), tune.name], [m.label_car(), tune.carName]].filter(([, value]) => value).map(([label, value]) => (
                <div key={label}>
                  <dt className="text-app-detail text-app-text-muted">{label}</dt>
                  <dd className="wrap-anywhere">{value}</dd>
                </div>
              ))}
            </dl>
          ) : row.laps.length > 0 && row.lapIds.map((id, index) => (
            <LapEntry key={id} lap={row.laps.find((lap) => lap.id === id)} badge={row.type === "compare" ? LAP_BADGES[index] : undefined} onRefresh={onRefresh} />
          ))}
        </div>
      </div>
      {canBeOpened && (
        <button type="button" disabled={!chatOrigin(row)} onClick={onOpen} className={`mt-3 w-full @min-[1180px]/workspace:mt-5 ${MAIN_PILL}`}>{openLabel(row)}</button>
      )}
    </section>
  );
}

export function MoreOnTrack({ rows, onSelect }: { rows: ChatRow[]; onSelect: (threadId: string) => void }) {
  if (rows.length === 0) return null;
  return (
    <section className="hidden shrink-0 rounded-app-card bg-app-card px-2.5 pt-4 pb-2.5 text-app-subtext text-app-text @min-[1180px]/workspace:block">
      <h2 className="px-3 pb-1.5 text-app-body font-semibold">{m.chats_more_on_track()}</h2>
      <ul>
        {rows.map((row) => (
          <li key={row.threadId}>
            <button type="button" onClick={() => onSelect(row.threadId)} className={`hover:bg-app-card-raised ${LIST_BUTTON}`}>
              <span className="line-clamp-2 leading-snug font-medium wrap-anywhere">{chatTitle(row)}</span>
              <span className="block truncate text-app-detail text-app-text-muted">{chatSubject(row)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
