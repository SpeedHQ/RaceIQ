import type { OnlineSyncBlock, UploadItem } from "@raceiq/online/contracts";
import { Check, CircleHelp, Clock, CloudUpload, type LucideIcon, Pause, RotateCw, Undo2, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { OnlineMessages } from "../../contracts/ui-host";
import { OnlineTimestamp } from "../components/OnlineTimestamp";
import { useOnlineUploads } from "../hooks/online-activity";
import { useOnlineHost, useRaceIqOnline } from "../hooks/raceiq-online";
import { onlineErrorMessage } from "../messages";
import { PILL, SettingsCard } from "./SettingsCard";

type LapStatus = { icon: LucideIcon; text: ReactNode };

function blockReason(block: OnlineSyncBlock, m: OnlineMessages): string {
  const reasons: Record<OnlineSyncBlock, () => string> = {
    signed_out: m.online_block_signed_out,
    consent_required: m.online_block_consent_required,
    private: m.online_block_private,
    preferences_unconfirmed: m.online_block_preferences_unconfirmed,
    offline: m.online_block_offline,
    service_unavailable: m.online_block_service_unavailable,
    account_unavailable: m.online_block_account_unavailable,
  };
  return reasons[block]();
}

function acceptedStatus({ validation }: UploadItem, m: OnlineMessages): LapStatus {
  if (validation === "validated") return { icon: Check, text: m.online_lap_checked() };
  if (validation === "pending") return { icon: Clock, text: m.online_lap_waiting_check() };
  return { icon: Check, text: m.online_lap_sent() };
}

function lapStatus(item: UploadItem, blockedBy: OnlineSyncBlock | null, m: OnlineMessages): LapStatus {
  const because = (status: string, reason = item.error && onlineErrorMessage(item.error.code, m)) => reason ? m.online_lap_reason({ status, reason }) : status;
  if (item.delivery === "withdrawn" || item.publication === "withdrawn") return { icon: Undo2, text: m.online_delivery_withdrawn() };
  if (item.delivery === "superseded") return { icon: Undo2, text: m.online_lap_replaced() };
  if (item.delivery === "rejected" || item.validation === "rejected") return { icon: X, text: because(m.online_lap_not_accepted()) };
  if (item.publication === "public") return { icon: Check, text: m.online_lap_on_board() };
  if (item.publication === "failed") return { icon: X, text: because(m.online_lap_board_failed()) };
  switch (item.delivery) {
    case "accepted": return acceptedStatus(item, m);
    case "preparing":
    case "uploading": return { icon: CloudUpload, text: m.online_lap_sending() };
    case "blocked": return { icon: Pause, text: because(m.online_lap_held(), item.error ? undefined : blockedBy && blockReason(blockedBy, m)) };
    case "ambiguous": return { icon: CircleHelp, text: because(m.online_lap_unknown()) };
    case "retry_wait":
    case "awaiting":
    case "queued":
      if (item.nextAttemptAt && Date.parse(item.nextAttemptAt) > Date.now()) return { icon: RotateCw, text: <>{m.online_upload_retry_at()} <OnlineTimestamp value={item.nextAttemptAt} /></> };
      if (item.delivery === "retry_wait") return { icon: RotateCw, text: because(m.online_lap_retry()) };
      return { icon: Clock, text: m.online_lap_waiting_send() };
  }
}

function SharedLap({ item, blockedBy }: { item: UploadItem; blockedBy: OnlineSyncBlock | null }) {
  const { TrackName, TrackOutline, m } = useOnlineHost();
  const { icon: Icon, text } = lapStatus(item, blockedBy, m);
  const track = item.gameId && item.trackId ? { gameId: item.gameId, trackId: item.trackId } : null;
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
      <span className="grid size-14 shrink-0 place-items-center">{track && <TrackOutline {...track} className="size-12 text-app-text" />}</span>
      <div className="min-w-0 flex-[1_1_12rem]">
        <p className="text-app-body font-semibold break-words text-app-text">{track ? <TrackName {...track} /> : m.online_lap_unknown_track()}</p>
        <p className="flex items-start gap-1.5 text-app-detail text-app-text-secondary"><Icon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" /><span className="min-w-0 break-words">{text}</span></p>
      </div>
      <span className="w-full pl-18 text-app-detail text-app-text-secondary tabular-nums @min-[640px]/workspace:w-auto @min-[640px]/workspace:pl-0"><OnlineTimestamp value={item.updatedAt} /></span>
    </li>
  );
}

function useLapPages(view: "queue" | "history") {
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const query = useOnlineUploads(view, cursors[cursors.length - 1]);
  const nextCursor = query.data?.nextCursor ?? null;
  return {
    items: query.data?.items ?? [],
    isPending: query.isPending,
    isFetching: query.isFetching,
    failed: query.isError || (!query.data && !query.isPending),
    stale: !!query.data?.stale,
    isFirst: cursors.length === 1,
    hasNext: nextCursor !== null,
    previous: () => setCursors((current) => current.slice(0, -1)),
    next: () => { if (nextCursor !== null) setCursors((current) => [...current, nextCursor]); },
  };
}

function LapPage({ label, pages, blockedBy }: { label: string; pages: ReturnType<typeof useLapPages>; blockedBy: OnlineSyncBlock | null }) {
  const { Button, m } = useOnlineHost();
  return <>
    {pages.items.length > 0 && <ul aria-label={label} className="divide-y divide-app-border">{pages.items.map((item) => <SharedLap key={item.id} item={item} blockedBy={blockedBy} />)}</ul>}
    {(!pages.isFirst || pages.hasNext) && (
      <div role="group" aria-label={label} className="flex flex-wrap gap-2 py-3">
        <Button variant="app-outline" className={PILL} disabled={pages.isFirst || pages.isFetching} onClick={pages.previous}>{m.online_page_previous()}</Button>
        <Button variant="app-outline" className={PILL} disabled={!pages.hasNext || pages.isFetching} onClick={pages.next}>{m.online_page_next()}</Button>
      </div>
    )}
  </>;
}

/** Laps waiting to be sent, then the ones that were. The history stays readable after signing out. */
export function SharedLaps() {
  const { m } = useOnlineHost();
  const online = useRaceIqOnline();
  const accountEpoch = online.state?.accountEpoch;
  return accountEpoch ? <SharedLapPages key={accountEpoch} online={online} m={m} /> : null;
}

function SharedLapPages({ online, m }: { online: ReturnType<typeof useRaceIqOnline>; m: OnlineMessages }) {
  const queue = useLapPages("queue");
  const history = useLapPages("history");
  const connected = online.state?.connection.status === "connected";
  const sync = online.state?.sync;
  const blockedBy = sync?.blockedBy ?? null;
  const pending = queue.isPending || history.isPending;
  const failed = queue.failed || history.failed;
  const empty = [queue, history].every(({ items, isFirst, hasNext }) => items.length === 0 && isFirst && !hasNext);
  if (!connected && empty && !failed) return null;
  const stale = online.isCachedState || !!online.transportError || queue.stale || history.stale;
  return (
    <SettingsCard>
      <section aria-labelledby="online-laps" aria-busy={queue.isFetching || history.isFetching}>
        <h3 id="online-laps" className="mb-2 text-xl font-semibold text-app-text">{m.online_laps_title()}</h3>
        <div className="space-y-1 text-app-detail text-app-text-secondary">
          {connected && blockedBy && <p role="status">{m.online_laps_paused({ reason: blockReason(blockedBy, m) })}</p>}
          {sync?.lastError && <p className="text-status-danger">{onlineErrorMessage(sync.lastError.code, m)}</p>}
          {stale && <p role="status">{m.online_queue_stale()}</p>}
          {failed && <p role="alert">{m.online_queue_unavailable()}</p>}
          {pending && !failed && <p role="status">{m.online_queue_checking()}</p>}
          {empty && !pending && !failed && <p role="status">{m.online_laps_empty()}</p>}
          {sync?.lastSyncedAt && <p>{m.online_queue_last_synced()}: <OnlineTimestamp value={sync.lastSyncedAt} /></p>}
        </div>
        {queue.items.length > 0 && <p className="mt-4 text-app-detail text-app-text-secondary">{m.online_laps_waiting_help()}</p>}
        <LapPage label={m.online_laps_waiting()} pages={queue} blockedBy={blockedBy} />
        <LapPage label={m.online_laps_sent()} pages={history} blockedBy={blockedBy} />
      </section>
    </SettingsCard>
  );
}
