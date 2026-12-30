import { useTracks } from "@raceiq/client-platform/hooks/catalog-queries";
import { m } from "@raceiq/client-platform/messages";
import { useGameId } from "@raceiq/client-platform/stores/game";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import type { ChatRow } from "@raceiq/shared/integrations/ai/chat-list";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { ChevronLeft, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { ChatConversation } from "./ChatConversation";
import { ChatLapCard, MoreOnTrack } from "./ChatLapCard";
import { ChatList, chatRowId } from "./ChatList";
import { type ChatFilter, chatOrigin, chatTrackId, filterChats } from "./chat-rows";
import { MAIN_PILL, PILL, ROUND_ICON } from "./styles";
import { useChats } from "./use-chats";

const MORE_ON_TRACK_LIMIT = 5;

function PageFrame({ count, back, children }: { count?: number; back?: () => void; children: ReactNode }) {
  return (
    <div className="flex h-full min-h-0 flex-col p-7 text-app-subtext text-app-text @max-[767px]/workspace:px-3.5 @max-[767px]/workspace:py-[18px]">
      {back && (
        <button type="button" onClick={back} className={`mb-2.5 shrink-0 self-start ps-3 @min-[768px]/workspace:hidden ${PILL}`}>
          <ChevronLeft aria-hidden="true" className="size-4" />
          {m.common_back()}
        </button>
      )}
      <h1 className={`mb-[18px] shrink-0 text-logbook-heading leading-[1.2] font-semibold tracking-logbook-heading @max-[767px]/workspace:mb-3 ${back ? "@max-[767px]/workspace:hidden" : ""}`}>
        {m.chats_title()}
        {count !== undefined && <span className="ms-1.5 font-normal text-app-text-muted tabular-nums">{count}</span>}
      </h1>
      {children}
    </div>
  );
}

function PageMessage({ alert = false, title, text, children }: { alert?: boolean; title: string; text?: string; children: ReactNode }) {
  return (
    <div role={alert ? "alert" : undefined} className="grid justify-items-center gap-1.5 px-5 py-[15cqh] text-center">
      <h2 className="text-app-visualization-value font-semibold tracking-tight">{title}</h2>
      {text && <p className="max-w-[34em] text-app-text-muted">{text}</p>}
      <div className="mt-4 flex flex-wrap justify-center gap-2.5">{children}</div>
    </div>
  );
}

function DeleteDialog({ open, onCancel, onConfirm }: { open: boolean; onCancel: () => void; onConfirm: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onCancel(); }}>
      <DialogContent showCloseButton={false} overlayClassName="bg-app-bg/60" className="rounded-app-card border-0 bg-app-card-raised p-[22px]">
        <DialogHeader>
          <DialogTitle className="text-app-title font-semibold">{m.chats_delete_title()}</DialogTitle>
          <DialogDescription className="text-app-text-secondary">{m.chats_delete_confirm()}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap justify-end gap-2.5">
          <button type="button" className={PILL} onClick={onCancel}>{m.common_cancel()}</button>
          <button type="button" className={MAIN_PILL} onClick={onConfirm}>{m.common_delete()}</button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function selectedChat(rows: ChatRow[] | undefined, addressed: string | undefined, shownId: string | undefined): ChatRow | undefined {
  if (!rows) return undefined;
  if (addressed !== undefined) return rows.find((row) => row.threadId === addressed);
  return rows.find((row) => row.threadId === shownId) ?? rows[0];
}

/** The chat in the address, or else the newest one, which stays shown when another chat gets a newer message. */
function useSelectedChat(rows: ChatRow[] | undefined, isFetching: boolean) {
  const navigate = useNavigate();
  const { chat } = useSearch({ strict: false }) as { chat?: unknown };
  const addressed = chat === undefined ? undefined : String(chat);
  const [shownId, setShownId] = useState<string>();
  const selected = selectedChat(rows, addressed, shownId);
  const nextShownId = addressed === undefined ? selected?.threadId : undefined;
  if (rows && nextShownId !== shownId) setShownId(nextShownId);

  const isUnknown = addressed !== undefined && !!rows && !selected && !isFetching;
  useEffect(() => {
    if (!isUnknown) return;
    void navigate({
      to: ".",
      replace: true,
      search: (current) => (String(current.chat) === addressed ? { ...current, chat: undefined } : current),
    });
  }, [isUnknown, addressed, navigate]);

  const show = (threadId: string | undefined, replace = false) => navigate({ to: ".", replace, search: { chat: threadId } });
  return {
    selected,
    isAddressed: addressed !== undefined,
    show,
    /** Moves on without opening a chat on a phone that is showing the list. */
    moveTo: async (threadId: string | undefined) => {
      if (addressed === undefined) setShownId(threadId);
      else await show(threadId, true);
    },
  };
}

function ChatsPending({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  if (!failed) return <p role="status" className="text-app-text-muted">{m.common_loading()}</p>;
  return (
    <PageMessage alert title={m.chats_load_failed()}>
      <button type="button" className={PILL} onClick={onRetry}>{m.label_retry()}</button>
    </PageMessage>
  );
}

function NoChats({ gameId }: { gameId: GameId }) {
  const params = { gameid: getGame(gameId).routePrefix };
  return (
    <PageMessage title={m.chats_empty_title()} text={m.chats_empty_desc()}>
      <Link to="/$gameid/sessions" params={params} className={MAIN_PILL}>{m.chats_choose_lap()}</Link>
      <Link to="/$gameid/compare" params={params} className={PILL}>{m.chats_compare_laps()}</Link>
    </PageMessage>
  );
}

function ChatsAlerts({ loadFailed, deleteFailed, onRetry }: { loadFailed: boolean; deleteFailed: boolean; onRetry: () => void }) {
  return (
    <>
      {loadFailed && (
        <p role="alert" className="mb-3 shrink-0 text-status-danger">
          {m.chats_load_failed()}{" "}
          <button type="button" className="cursor-pointer underline" onClick={onRetry}>{m.label_retry()}</button>
        </p>
      )}
      {deleteFailed && <p role="alert" className="mb-3 shrink-0 text-status-danger">{m.chats_delete_failed()}</p>}
    </>
  );
}

function SelectedChatPanel({ selected, isAddressed, onChanged, onDelete }: { selected: ChatRow | undefined; isAddressed: boolean; onChanged: () => void; onDelete: (row: ChatRow) => void }) {
  return (
    <section aria-label={m.ai_chat_title()} className={`min-h-0 min-w-0 @max-[767px]/workspace:order-2 @min-[768px]/workspace:col-start-2 @min-[768px]/workspace:row-span-2 @min-[768px]/workspace:row-start-1 @min-[1180px]/workspace:row-span-1 @min-[1180px]/workspace:row-start-1 ${isAddressed ? "" : "@max-[767px]/workspace:hidden"}`}>
      {selected ? (
        <ChatConversation
          key={selected.threadId}
          row={selected}
          onChanged={onChanged}
          headerActions={
            <button type="button" title={m.chats_delete_title()} aria-label={m.chats_delete_title()} onClick={() => onDelete(selected)} className={ROUND_ICON}>
              <Trash2 aria-hidden="true" className="size-[17px]" />
            </button>
          }
        />
      ) : <p role="status" className="h-full rounded-app-card bg-app-card p-5 text-app-text-muted">{m.common_loading()}</p>}
    </section>
  );
}

function SelectedChatContext({ gameId, selected, rows, tracks, isAddressed, onOpenOrigin, onRefresh, onSelect }: {
  gameId: GameId;
  selected: ChatRow;
  rows: ChatRow[];
  tracks: ReturnType<typeof useTracks>["data"];
  isAddressed: boolean;
  onOpenOrigin: () => void;
  onRefresh: () => void;
  onSelect: (threadId: string) => void;
}) {
  const trackId = chatTrackId(selected);
  const moreOnTrack = trackId ? rows.filter((row) => row !== selected && chatTrackId(row) === trackId).slice(0, MORE_ON_TRACK_LIMIT) : [];
  return (
    <div className={`flex min-h-0 min-w-0 flex-col gap-3.5 overflow-y-auto [scrollbar-width:none] @max-[767px]/workspace:order-1 @min-[768px]/workspace:col-start-1 @min-[768px]/workspace:row-start-2 @min-[1180px]/workspace:col-start-3 @min-[1180px]/workspace:row-start-1 ${isAddressed ? "" : "@max-[767px]/workspace:hidden"}`}>
      <ChatLapCard gameId={gameId} row={selected} track={tracks?.find((track) => track.id === trackId)} onOpen={onOpenOrigin} onRefresh={onRefresh} />
      <MoreOnTrack rows={moreOnTrack} onSelect={onSelect} />
    </div>
  );
}

function ChatsWorkspace({ gameId }: { gameId: GameId }) {
  const navigate = useNavigate();
  const { rows, isFetching, isError, refresh, deleteChat, forget } = useChats(gameId);
  const { selected, isAddressed, show, moveTo } = useSelectedChat(rows, isFetching);
  const { data: tracks } = useTracks();
  const loadFailed = isError && !isFetching;
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ChatFilter>("all");
  const [doomed, setDoomed] = useState<ChatRow | null>(null);
  const [deleteFailed, setDeleteFailed] = useState(false);

  if (!rows) {
    return (
      <PageFrame>
        <ChatsPending failed={loadFailed} onRetry={refresh} />
      </PageFrame>
    );
  }
  if (rows.length === 0) {
    return (
      <PageFrame>
        <NoChats gameId={gameId} />
      </PageFrame>
    );
  }

  const listed = filterChats(rows, filter, search);
  const removeChat = async ({ threadId }: ChatRow) => {
    setDoomed(null);
    setDeleteFailed(false);
    try {
      await deleteChat(threadId);
    } catch {
      setDeleteFailed(true);
      refresh();
      return;
    }
    if (threadId === selected?.threadId) {
      const index = listed.findIndex((row) => row.threadId === threadId);
      const next = listed[index + 1] ?? listed[index - 1] ?? rows.find((row) => row.threadId !== threadId);
      await moveTo(next?.threadId);
    }
    await forget(threadId);
  };
  const backToList = () => {
    void show(undefined).then(() => {
      if (selected) document.getElementById(chatRowId(selected.threadId))?.focus();
    });
  };
  const openOrigin = () => {
    const origin = selected && chatOrigin(selected);
    if (origin) void navigate(origin);
  };

  return (
    <PageFrame count={listed.length} back={isAddressed ? backToList : undefined}>
      <ChatsAlerts loadFailed={loadFailed} deleteFailed={deleteFailed} onRetry={refresh} />
      <div className={`grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] gap-3.5 @max-[767px]/workspace:gap-2.5 ${isAddressed ? "grid-rows-[auto_minmax(0,1fr)]" : "grid-rows-[minmax(0,1fr)]"} @min-[768px]/workspace:grid-cols-[300px_minmax(0,1fr)] @min-[768px]/workspace:grid-rows-[minmax(0,1fr)_auto] @min-[1180px]/workspace:grid-cols-[clamp(300px,19cqw,320px)_minmax(0,1fr)_clamp(280px,21cqw,350px)] @min-[1180px]/workspace:grid-rows-[minmax(0,1fr)]`}>
        <div className={`min-h-0 min-w-0 ${isAddressed ? "@max-[767px]/workspace:hidden" : ""}`}>
          <ChatList
            rows={listed}
            selectedId={selected?.threadId}
            search={search}
            filter={filter}
            onSearch={setSearch}
            onFilter={setFilter}
            onSelect={(threadId) => void show(threadId)}
            onDelete={setDoomed}
          />
        </div>
        <SelectedChatPanel selected={selected} isAddressed={isAddressed} onChanged={refresh} onDelete={setDoomed} />
        {selected && (
          <SelectedChatContext gameId={gameId} selected={selected} rows={rows} tracks={tracks} isAddressed={isAddressed} onOpenOrigin={openOrigin} onRefresh={refresh} onSelect={(threadId) => void show(threadId)} />
        )}
      </div>
      <DeleteDialog open={doomed !== null} onCancel={() => setDoomed(null)} onConfirm={() => { if (doomed) void removeChat(doomed); }} />
    </PageFrame>
  );
}

export function ChatsPage() {
  const gameId = useGameId();
  return gameId ? <ChatsWorkspace key={gameId} gameId={gameId} /> : null;
}
