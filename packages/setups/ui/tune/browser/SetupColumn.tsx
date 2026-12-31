import { m } from "@raceiq/client-platform/messages";
import type { GameId } from "@raceiq/shared/games/ids";
import { SetupLetter, MAX_COMPARED } from "./SetupLetter";
import { SetupTrackOutline } from "./SetupTrackOutline";
import type { TuneRow } from "./types";
import { authorLabel, categoryLabel, joinFacts, lapCountLabel, trackLabel } from "./row-text";
import { CARD, CARD_PILL, LIST_ROW, QUIET } from "./styles";

const PAGE_SIZE = 50;

function Pager({ page, totalPages, total, onPage }: { page: number; totalPages: number; total: number; onPage: (page: number) => void }) {
  return (
    <div className="flex flex-wrap items-center justify-center gap-2 px-2 pt-2">
      <button type="button" className={CARD_PILL} onClick={() => onPage(page - 1)} disabled={page === 0}>{m.setup_prev_button()}</button>
      <button type="button" className={CARD_PILL} onClick={() => onPage(page + 1)} disabled={page >= totalPages - 1}>{m.setup_next_button()}</button>
      <span className={`w-full text-center ${QUIET}`}>
        {m.lmu_setup_ws_page_range({ first: page * PAGE_SIZE + 1, last: Math.min(total, (page + 1) * PAGE_SIZE), total, page: page + 1, pages: totalPages })}
      </span>
    </div>
  );
}

function SetupItem({ gameId, row, trackName, selected, pick, disabled, onSelect }: {
  gameId: GameId;
  row: TuneRow;
  trackName: string;
  selected: boolean;
  /** Set while comparing: the place this setup has been picked for, or null. */
  pick: number | null | undefined;
  disabled: boolean;
  onSelect: () => void;
}) {
  const outlineTrackId = row.outlineTrackId === undefined ? row.trackId : row.outlineTrackId;
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onSelect}
      className={`flex w-full shrink-0 items-center gap-3 px-3 py-[11px] hover:bg-app-card-raised aria-pressed:bg-app-selected disabled:cursor-not-allowed disabled:opacity-50 ${LIST_ROW}`}
    >
      {pick !== undefined && <SetupLetter index={pick} />}
      <span className="min-w-0 flex-1">
        <b className="block truncate font-semibold">{row.name}</b>
        <span className={`block truncate ${QUIET}`}>{trackName}</span>
        <span className={`block truncate ${QUIET}`}>
          {joinFacts([authorLabel(row), row.lapTimeRaw ?? categoryLabel(row.category), row.lapStats && lapCountLabel(row.lapStats.lapCount)])}
        </span>
      </span>
      {outlineTrackId !== null && <SetupTrackOutline gameId={gameId} trackId={outlineTrackId} />}
    </button>
  );
}

interface SetupColumnProps {
  gameId: GameId;
  rows: readonly TuneRow[];
  trackNames: Record<string, string>;
  selectedKey: string;
  /** The picked setups in the order of their letters, or null while not comparing. */
  picks: readonly string[] | null;
  page: number;
  onPage: (page: number) => void;
  onSelect: (key: string) => void;
  onPick: (key: string) => void;
  onToggleCompare: () => void;
}

export function SetupColumn({ gameId, rows, trackNames, selectedKey, picks, page, onPage, onSelect, onPick, onToggleCompare }: SetupColumnProps) {
  const totalPages = Math.ceil(rows.length / PAGE_SIZE);
  const shownPage = Math.min(page, totalPages - 1);
  const pickIndex = (key: string) => {
    const index = picks?.indexOf(key) ?? -1;
    return index < 0 ? null : index;
  };
  return (
    <section aria-label={m.tab_setups()} className={`flex max-h-[70cqh] min-h-0 flex-col p-2 @min-[1000px]/workspace:max-h-none ${CARD}`}>
      <div className="flex items-center justify-between gap-2 pb-2 pl-3">
        <span className={QUIET} aria-live="polite">{picks ? m.setup_compare_selected({ count: picks.length, max: MAX_COMPARED }) : m.tab_setups()}</span>
        <button type="button" className={CARD_PILL} aria-pressed={picks !== null} disabled={rows.length < 2} onClick={onToggleCompare}>{m.lmu_setup_ws_compare()}</button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto [scrollbar-width:thin]">
        {rows.slice(shownPage * PAGE_SIZE, (shownPage + 1) * PAGE_SIZE).map((row) => {
          const pick = picks ? pickIndex(row.key) : undefined;
          return (
            <SetupItem
              key={row.key}
              gameId={gameId}
              row={row}
              trackName={trackLabel(row, trackNames)}
              selected={picks ? pick !== null : row.key === selectedKey}
              pick={pick}
              disabled={picks !== null && pick === null && (picks.length >= MAX_COMPARED || Boolean(row.error))}
              onSelect={() => (picks ? onPick : onSelect)(row.key)}
            />
          );
        })}
      </div>
      {totalPages > 1 && <Pager page={shownPage} totalPages={totalPages} total={rows.length} onPage={onPage} />}
    </section>
  );
}
