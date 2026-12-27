import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { type EvaluationReason, evaluationReasonLabel, selectEvaluationLaps } from "@raceiq/analysis-core/racing/laps/review-selection";
import { MAX_ANALYSE_LAPS } from "../contracts/search";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { Badge } from "@raceiq/client-ui/badge";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";

type Selection = { lapIds: number[]; primaryLapId: number };
type SortMode = "lapNumber" | "lapTime" | `sector:${number}`;

const FASTEST_PRESET = 5;
const SEARCH_THRESHOLD = 15;
const QUIET_REASONS: ReadonlySet<EvaluationReason> = new Set(["chosen", "auto", "slower-than-cap"]);

export interface SessionLapSelectionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  laps: readonly LapMeta[];
  selectedLapIds: readonly number[];
  primaryLapId: number;
  confirmLabel?: string;
  onApply: (selection: Selection) => void;
}

const timeOrLast = (time: number | undefined) => (time != null && time > 0 ? time : Number.POSITIVE_INFINITY);

function sortValue(lap: LapMeta, mode: SortMode) {
  if (mode === "lapNumber") return lap.lapNumber;
  return timeOrLast(mode === "lapTime" ? lap.lapTime : lap.sectorTimes?.[Number(mode.slice(7))]);
}

function fastestFirst(laps: readonly LapMeta[]) {
  return [...laps].sort((a, b) => timeOrLast(a.lapTime) - timeOrLast(b.lapTime) || a.lapNumber - b.lapNumber);
}

export function SessionLapSelectionDialog({ open, onOpenChange, laps, selectedLapIds, primaryLapId, confirmLabel, onApply }: SessionLapSelectionDialogProps) {
  const [draftIds, setDraftIds] = useState<number[]>([]);
  const [draftPrimary, setDraftPrimary] = useState(0);
  const [query, setQuery] = useState("");
  const wasOpen = useRef(false);

  useEffect(() => {
    if (!open) {
      wasOpen.current = false;
      return;
    }
    if (wasOpen.current) return;
    wasOpen.current = true;
    setDraftIds([...selectedLapIds]);
    setDraftPrimary(primaryLapId);
    setQuery("");
  }, [open, primaryLapId, selectedLapIds]);

  const fastestValid = useMemo(() => fastestFirst(laps.filter((lap) => lap.isValid && lap.lapTime > 0)), [laps]);
  const select = (ids: number[], primary: number) => {
    setDraftIds(ids);
    setDraftPrimary(ids.includes(primary) ? primary : fastestFirst(laps.filter((lap) => ids.includes(lap.id)))[0]?.id ?? 0);
  };
  const toggleLap = (id: number, checked: boolean) => select(checked ? [...draftIds, id] : draftIds.filter((candidate) => candidate !== id), draftPrimary);
  const selectFastest = (count: number) => {
    const ids = fastestValid.slice(0, count).map((lap) => lap.id);
    select(ids, ids[0]!);
  };
  const selectedLaps = laps.filter((lap) => draftIds.includes(lap.id)).sort((a, b) => a.lapNumber - b.lapNumber);
  const canApply = draftIds.length > 0 && draftIds.length <= MAX_ANALYSE_LAPS && draftIds.includes(draftPrimary);
  const apply = () => {
    if (!canApply) return;
    onApply({ lapIds: selectedLaps.map((lap) => lap.id), primaryLapId: draftPrimary });
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="wide" showCloseButton={false} overlayClassName="bg-app-bg/60" className="@container/session-lap flex max-h-[85vh] max-w-3xl flex-col gap-0 overflow-hidden bg-app-bg p-0">
        <DialogHeader className="flex shrink-0 flex-row items-start justify-between gap-3 px-4 pb-3 pt-4">
          <div className="min-w-0">
            <DialogTitle className="text-app-title font-semibold text-app-text">{m.review_choose_laps_title()}</DialogTitle>
            <DialogDescription className="mt-1 text-app-subtext text-app-text-muted">{m.review_choose_laps_description()}</DialogDescription>
          </div>
          <Button variant="close-action" size="icon-sm" onClick={() => onOpenChange(false)} className="shrink-0" aria-label={m.review_close()}><X className="size-4" /></Button>
        </DialogHeader>
        <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 pb-3">
          {fastestValid.length > 0 && <Button variant="app-outline" size="app-sm" onClick={() => selectFastest(1)}>{m.review_fastest_lap_only()}</Button>}
          {fastestValid.length > 1 && <Button variant="app-outline" size="app-sm" onClick={() => selectFastest(FASTEST_PRESET)}>{m.review_fastest_five_laps()}</Button>}
          {laps.length > SEARCH_THRESHOLD && (
            <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label={m.review_search_laps()} placeholder={m.review_search_laps_placeholder()} className="h-7 w-full rounded border border-app-border bg-app-bg px-2 text-app-subtext text-app-text outline-none focus:border-app-accent @lg/session-lap:ml-auto @lg/session-lap:w-48" />
          )}
        </div>
        <LapTable query={query} laps={laps} draftIds={draftIds} draftPrimary={draftPrimary} onToggle={toggleLap} onPrimary={(id) => select(draftIds.includes(id) ? draftIds : [...draftIds, id], id)} />
        <DialogFooter className="-mx-0 -mb-0 shrink-0 flex-row flex-wrap items-center justify-between gap-2 rounded-none border-t border-app-border bg-transparent px-4 py-3">
          <p role="status" className={`text-app-subtext ${draftIds.length === 0 ? "text-status-danger" : "text-app-text-muted"}`}>
            {draftIds.length === 0 ? m.review_choose_at_least_one_lap() : m.review_laps_selected({ count: draftIds.length, max: MAX_ANALYSE_LAPS })}
            {draftIds.length > 0 && <span className="block text-app-label">{m.review_lap()} {selectedLaps.map((lap) => lap.lapNumber).join(", ")}</span>}
          </p>
          <div className="flex gap-2">
            <Button variant="app-outline" size="app-sm" onClick={() => onOpenChange(false)}>{m.review_cancel()}</Button>
            <Button variant="app-primary" size="app-sm" disabled={!canApply} onClick={apply}>{confirmLabel ?? m.review_apply()}</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LapTable({ query, laps, draftIds, draftPrimary, onToggle, onPrimary }: {
  query: string;
  laps: readonly LapMeta[];
  draftIds: number[];
  draftPrimary: number;
  onToggle: (id: number, checked: boolean) => void;
  onPrimary: (id: number) => void;
}) {
  const [sort, setSort] = useState<{ mode: SortMode; descending: boolean }>({ mode: "lapTime", descending: false });
  const reasons = useMemo(() => selectEvaluationLaps([...laps]).reasonById, [laps]);
  const sectorCount = Math.max(0, ...laps.map((lap) => lap.sectorTimes?.length ?? 0));
  const bestLapTime = Math.min(...laps.filter((lap) => lap.isValid).map((lap) => timeOrLast(lap.lapTime)));
  const bestSectorTimes = Array.from({ length: sectorCount }, (_, index) => Math.min(...laps.map((lap) => timeOrLast(lap.sectorTimes?.[index]))));
  const sortedLaps = useMemo(() => [...laps].sort((a, b) => {
    if (sort.mode === "lapTime" && a.isValid !== b.isValid) return a.isValid ? -1 : 1;
    const [aValue, bValue] = [sortValue(a, sort.mode), sortValue(b, sort.mode)];
    return (aValue === bValue ? 0 : aValue - bValue) * (sort.descending ? -1 : 1) || a.lapNumber - b.lapNumber;
  }), [laps, sort]);
  const sortButton = (mode: SortMode, label: string, className: string) => (
    <button key={mode} type="button" aria-pressed={sort.mode === mode} className={`rounded hover:text-app-text focus-visible:outline-2 focus-visible:outline-app-accent ${sort.mode === mode ? "text-app-text" : ""} ${className}`} onClick={() => setSort({ mode, descending: sort.mode === mode && !sort.descending })}>
      {label}{sort.mode === mode ? (sort.descending ? " ↓" : " ↑") : ""}
    </button>
  );
  const needle = query.trim().toLowerCase();
  const visibleLaps = needle === "" ? sortedLaps : sortedLaps.filter((lap) => `${m.review_lap()} ${lap.lapNumber} ${lap.isValid ? "" : m.review_invalid_lap()}`.toLowerCase().includes(needle));
  const atLimit = draftIds.length >= MAX_ANALYSE_LAPS;
  return (
    <fieldset className="flex min-h-0 flex-1 flex-col border-t border-app-border">
      <legend className="sr-only">{m.review_session_laps()}</legend>
      <div data-testid="lap-picker-list" className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="sticky top-0 z-10 flex items-center gap-3 border-b border-app-border bg-app-bg px-4 py-2 text-app-label text-app-text-muted">
        <span className="w-4 shrink-0" />
        <span className="w-32 shrink-0">{m.review_primary()}</span>
        {sortButton("lapNumber", m.review_lap(), "min-w-20 flex-1 text-left")}
        {sortButton("lapTime", m.review_time(), "w-20 shrink-0 text-right")}
        {Array.from({ length: sectorCount }, (_, index) => sortButton(`sector:${index}`, `S${index + 1}`, "hidden w-16 shrink-0 text-right @2xl/session-lap:block"))}
      </div>
      {visibleLaps.length === 0 && <p className="py-6 text-center text-app-subtext text-app-text-muted">{m.review_no_laps_match()}</p>}
      {visibleLaps.map((lap) => (
        <LapRow
          key={lap.id}
          lap={lap}
          reason={reasons.get(lap.id) ?? "invalid"}
          selected={draftIds.includes(lap.id)}
          primary={draftPrimary === lap.id}
          locked={atLimit && !draftIds.includes(lap.id)}
          bestLapTime={bestLapTime}
          bestSectorTimes={bestSectorTimes}
          onToggle={(checked) => onToggle(lap.id, checked)}
          onPrimary={() => onPrimary(lap.id)}
        />
      ))}
      </div>
    </fieldset>
  );
}

function LapRow({ lap, reason, selected, primary, locked, bestLapTime, bestSectorTimes, onToggle, onPrimary }: {
  lap: LapMeta;
  reason: EvaluationReason;
  selected: boolean;
  primary: boolean;
  locked: boolean;
  bestLapTime: number;
  bestSectorTimes: number[];
  onToggle: (checked: boolean) => void;
  onPrimary: () => void;
}) {
  const checkboxId = useId();
  const paceClass = (time: number | undefined, best: number, fallback: string) => (time != null && time > 0 && time === best ? "text-(--lap-pace-best)" : fallback);
  return (
    <div className={`relative flex items-stretch border-b border-app-border/50 last:border-b-0 ${selected ? "bg-app-accent/10" : locked ? "opacity-50" : "hover:bg-app-surface-hover"}`}>
      <label className={`flex shrink-0 items-center pl-4 pr-3 ${locked ? "cursor-not-allowed" : "cursor-pointer"}`}>
        <input id={checkboxId} type="checkbox" className="size-4 shrink-0 accent-app-accent" aria-label={m.review_display_lap({ lap: lap.lapNumber })} checked={selected} disabled={locked} onChange={(event) => onToggle(event.target.checked)} />
      </label>
      <label className={`relative flex w-35 shrink-0 items-center pr-3 ${locked ? "cursor-not-allowed" : "cursor-pointer"}`}>
        <input type="radio" name="session-primary-lap" className="peer absolute inset-0 cursor-[inherit] opacity-0" aria-label={m.review_primary_lap({ lap: lap.lapNumber })} checked={primary} disabled={locked} onChange={onPrimary} />
        <span className={`rounded-full border px-2.5 py-1 text-app-label peer-focus-visible:outline-2 peer-focus-visible:outline-app-accent ${primary ? "border-app-accent bg-app-accent/15 font-semibold text-app-accent" : "border-app-border text-app-text-muted hover:text-app-text"}`}>{primary ? m.review_primary() : m.review_set_primary()}</span>
      </label>
      <label htmlFor={checkboxId} className={`flex min-w-0 flex-1 items-center gap-3 py-2.5 pr-4 ${locked ? "cursor-not-allowed" : "cursor-pointer"}`}>
        <span className="flex min-w-20 flex-1 flex-wrap items-center gap-x-2 gap-y-1 text-app-body text-app-text">
          {m.review_lap()} {lap.lapNumber}
          {!QUIET_REASONS.has(reason) && <Badge variant={reason === "invalid" ? "danger" : "warning"} size="compact">{evaluationReasonLabel(reason)}</Badge>}
        </span>
        <span className={`w-20 shrink-0 text-right font-mono text-app-body font-semibold tabular-nums ${lap.isValid ? paceClass(lap.lapTime, bestLapTime, "text-app-text") : "text-app-text"}`}>{formatLapTime(lap.lapTime)}</span>
        {bestSectorTimes.map((best, index) => {
          const time = lap.sectorTimes?.[index];
          return <span key={index} className={`hidden w-16 shrink-0 text-right font-mono text-app-subtext tabular-nums @2xl/session-lap:block ${paceClass(time, best, "text-app-text-muted")}`}>{time != null && time > 0 ? formatLapTime(time) : "—"}</span>;
        })}
      </label>
    </div>
  );
}
