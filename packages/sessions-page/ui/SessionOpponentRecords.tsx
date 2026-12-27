import { useEffect, useRef, useState } from "react";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { useOpponentLapCatalog } from "@raceiq/client-platform/hooks/opponents";
import { OpponentHeading, SessionOpponentTable } from "./SessionOpponentTable";

export function SessionOpponentRecords({ session, laps, enabled }: { session: SessionMeta; laps: readonly LapMeta[]; enabled: boolean }) {
  const returnStateKey = `opponent-replay-return:${session.id}`;
  const [expandedOpponents, setExpandedOpponents] = useState<ReadonlySet<string>>(() => {
    try {
      const stored = sessionStorage.getItem(returnStateKey);
      const state = stored ? JSON.parse(stored) as { expanded?: unknown } : null;
      return new Set(Array.isArray(state?.expanded) ? state.expanded.filter((value): value is string => typeof value === "string") : []);
    } catch { return new Set(); }
  });
  const sectionRef = useRef<HTMLElement>(null);
  const restoredScrollRef = useRef(false);
  const [surfaceVisible, setSurfaceVisible] = useState(false);
  const selected = laps.find((lap) => lap.processing.state === "ready")
    ?? laps.find((lap) => lap.processing.stage === "opponent-index")
    ?? laps[0] ?? null;
  useEffect(() => {
    const section = sectionRef.current;
    if (!section) return;
    const observer = new ResizeObserver(([entry]) => {
      setSurfaceVisible(Boolean(entry && entry.contentRect.width > 0 && entry.contentRect.height > 0));
    });
    observer.observe(section);
    return () => observer.disconnect();
  }, []);
  const sessionReady = session.processing.state === "ready";
  const selectedReady = sessionReady && selected?.processing.state === "ready";
  const catalogReadable = sessionReady && selected != null &&
    (selected.processing.state === "ready" || selected.processing.stage === "opponent-index");
  const query = useOpponentLapCatalog(enabled && surfaceVisible && catalogReadable ? selected!.id : null);
  const catalog = query.isFetching && !query.data ? undefined : query.data;
  const processing = !sessionReady ? session.processing : selected?.processing.state !== "ready" ? selected?.processing : undefined;
  const catalogStatusVisible = processing?.stage === "opponent-index" &&
    (query.error != null || (catalog != null && catalog.indexState !== "ready"));
  const processingMessage = catalogStatusVisible ? null
    : processing?.state === "queued" ? m.recording_processing_queued()
      : processing?.state === "processing" ? m.recording_processing_running()
        : processing?.state === "failed" ? m.recording_processing_failed({ error: processing.error })
          : null;
  const retainedDataAvailable = catalog?.opponentRetention === "retained" &&
    catalog.opponentAvailability !== "missing" && catalog.opponentAvailability !== "corrupt";
  const errorCode = query.error && "code" in query.error ? query.error.code : null;
  useEffect(() => {
    if (!surfaceVisible || !selectedReady || catalog?.indexState !== "ready" || restoredScrollRef.current) return;
    try {
      const stored = sessionStorage.getItem(returnStateKey);
      if (!stored) return;
      const state = JSON.parse(stored) as { scrollTop?: unknown };
      const table = sectionRef.current?.querySelector<HTMLElement>('[data-slot="table-container"]');
      if (!table) return;
      if (typeof state.scrollTop === "number" && Number.isFinite(state.scrollTop)) table.scrollTop = state.scrollTop;
      restoredScrollRef.current = true;
      sessionStorage.removeItem(returnStateKey);
    } catch {}
  }, [catalog, returnStateKey, selectedReady, surfaceVisible]);
  const tableVisible = selectedReady && catalog?.indexState === "ready" && retainedDataAvailable && catalog.sessions.length > 0;
  const rememberPosition = () => {
    try {
      const table = sectionRef.current?.querySelector<HTMLElement>('[data-slot="table-container"]');
      sessionStorage.setItem(returnStateKey, JSON.stringify({ expanded: [...expandedOpponents], scrollTop: table?.scrollTop ?? 0 }));
    } catch {}
  };
  const toggleOpponent = (id: string) => setExpandedOpponents((current) => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  return <section ref={sectionRef} data-testid="opponent-sessions" aria-label={m.compare_reference_opponents()} className="ses-opp ses-laps">
    {!tableVisible && <OpponentHeading />}
    {!selected && !processingMessage && <p className="ses-opp-status">{m.sessions_opponents_none()}</p>}
    {processingMessage && <p className="ses-opp-status" role={processing?.state === "failed" ? "alert" : "status"} data-processing-state={processing?.state}>{processingMessage}</p>}
    {selected && query.isFetching && !processingMessage && <p className="ses-opp-status" role="status">{m.sessions_opponents_loading()}</p>}
    {selected && query.error && errorCode === "OPPONENT_DATA_REMOVED" && <p className="ses-opp-status" role="status" data-opponent-state="removed">{m.compare_opponent_removed()}</p>}
    {selected && query.error && errorCode === "OPPONENT_INDEX_FAILED" && <div role="alert" data-opponent-state="failed" className="ses-opp-status">
      <span>{m.compare_opponent_index_failed()}</span>
      {selected.processing.state === "failed" && selected.processing.stage === "opponent-index" && <span>{selected.processing.error}</span>}
      <Button type="button" className="ses-btn" onClick={() => { void query.refetch(); }}>{m.recording_processing_refresh()}</Button>
    </div>}
    {selected && query.error && errorCode !== "OPPONENT_DATA_REMOVED" && errorCode !== "OPPONENT_INDEX_FAILED" && <p className="ses-opp-status" role="alert">{m.sessions_opponents_unavailable()}</p>}
    {selected && catalog && <>
      {catalog.opponentRetention === "removed" && <p className="ses-opp-status" role="status" data-opponent-state="removed">{m.compare_opponent_removed()}</p>}
      {catalog.opponentRetention === "not-recorded" && <p className="ses-opp-status" role="status" data-opponent-state="not-recorded">{m.compare_opponent_not_recorded()}</p>}
      {(catalog.opponentAvailability === "missing" || catalog.opponentAvailability === "corrupt") && <p className="ses-opp-status" role="status" data-opponent-state={catalog.opponentAvailability}>{catalog.opponentAvailability === "corrupt" ? m.storage_opponents_skip_invalid_source() : m.lmu_state_missing()}</p>}
      {retainedDataAvailable && catalog.indexState === "waiting-finalization" && <p className="ses-opp-status" role="status" data-opponent-state="waiting-finalization">{m.compare_opponent_index_waiting()}</p>}
      {retainedDataAvailable && catalog.indexState === "queued" && <p className="ses-opp-status" role="status" data-opponent-state="queued">{m.compare_opponent_index_queued()}</p>}
      {retainedDataAvailable && catalog.indexState === "building" && <p className="ses-opp-status" role="status" data-opponent-state="building">{m.compare_opponent_index_building()}</p>}
      {retainedDataAvailable && catalog.indexState === "failed" && <div role="alert" data-opponent-state="failed" className="ses-opp-status">
        <span>{m.compare_opponent_index_failed()}</span>
        {selected.processing.state === "failed" && selected.processing.stage === "opponent-index" && <span>{selected.processing.error}</span>}
        <Button type="button" className="ses-btn" onClick={() => { void query.refetch(); }}>{m.recording_processing_refresh()}</Button>
      </div>}
      {catalog.indexState === "not-required" && catalog.opponentRetention === "retained" && catalog.opponentAvailability !== "missing" && catalog.opponentAvailability !== "corrupt" && <p className="ses-opp-status" role="status" data-opponent-state="not-required">{m.sessions_opponents_unavailable()}</p>}
      {tableVisible && <SessionOpponentTable
        session={session}
        laps={laps}
        playerLapId={selected.id}
        catalog={catalog}
        expandedOpponents={expandedOpponents}
        toggleOpponent={toggleOpponent}
        rememberPosition={rememberPosition}
      />}
      {selectedReady && catalog.indexState === "ready" && retainedDataAvailable && catalog.sessions.length === 0 && <p className="ses-opp-status">{m.sessions_opponents_none()}</p>}
    </>}
  </section>;
}
