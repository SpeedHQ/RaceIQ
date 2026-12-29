import { CompareAiPanel } from "@/components/comparison/CompareAiPanel";
import { AiPanel } from "@raceiq/assistant-ui/ui";
import { ProcessingStatus } from "@raceiq/client-ui/ProcessingStatus";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { isAiChatConfigured } from "@raceiq/client-platform/settings/is-ai-configured";
import { TuneSetupChat, useExperiment } from "@raceiq/setups/ui";
import type { ChatRow } from "@raceiq/shared/integrations/ai/chat-list";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { chatCars } from "./chat-rows";
import { PILL } from "./styles";

interface ChatConversationProps {
  row: ChatRow;
  headerActions: ReactNode;
  /** Loads the chat list again. */
  onChanged: () => void;
}

/** Takes the place of the message box. */
function Note({ alert = false, children }: { alert?: boolean; children: ReactNode }) {
  return (
    <div role={alert ? "alert" : "status"} className="flex min-h-13 flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-3xl bg-app-card-raised py-2 ps-[18px] pe-2 text-app-subtext text-app-text-secondary">
      {children}
    </div>
  );
}

function useSetupNote(): ReactNode {
  const { displaySettings } = useSettings();
  if (isAiChatConfigured(displaySettings)) return undefined;
  return (
    <Note>
      <p>{m.ai_chat_add_provider_key()}</p>
      <Link to="/settings/$section" params={{ section: "ai" }} className={PILL}>{m.ai_chat_setup_ai()}</Link>
    </Note>
  );
}

function deletedLapText({ type, lapIds, laps }: ChatRow): string | undefined {
  if (laps.length === lapIds.length) return undefined;
  if (type === "analyse") return m.chats_note_lap_deleted();
  return laps.length === 0 ? m.chats_note_laps_deleted() : m.chats_note_one_deleted();
}

function LapConversation({ row, headerActions, onChanged }: ChatConversationProps) {
  const setupNote = useSetupNote();
  const deletedText = deletedLapText(row);
  const waitingLap = row.laps.find((lap) => lap.processing?.state !== "ready");
  let closed = setupNote;
  if (deletedText) closed = <Note><p>{deletedText}</p></Note>;
  else if (!closed && waitingLap) closed = <Note><ProcessingStatus processing={waitingLap.processing} onRefresh={onChanged} /></Note>;

  const page = { closed, headerActions, onChanged };
  const cars = chatCars(row);
  if (row.type === "analyse") return <AiPanel {...page} lapId={row.lapIds[0]} carName={cars[0] ?? ""} trackName={row.trackName} />;
  const [lapA, lapB] = row.lapIds.map((id) => {
    const lap = row.laps.find((candidate) => candidate.id === id);
    return { id, label: lap ? m.analyse_lap_number({ lap: String(lap.lapNumber) }) : m.chats_lap_deleted(), lapTime: lap?.lapTime ?? 0 };
  });
  return <CompareAiPanel {...page} lapA={lapA} lapB={lapB} keyTerms={[row.trackName, ...cars].filter(Boolean)} />;
}

function ExperimentConversation({ row, experimentId, headerActions, onChanged }: ChatConversationProps & { experimentId: number }) {
  const setupNote = useSetupNote();
  const { data, isError, isFetching, isFetchedAfterMount, refetch } = useExperiment(experimentId);
  useEffect(() => {
    // The cached version can be from before a change elsewhere.
    void refetch({ cancelRefetch: false });
  }, [refetch]);

  let closed = setupNote;
  if (!closed && isError && !isFetching) {
    closed = (
      <Note alert>
        <p>{m.chats_experiment_failed()}</p>
        <button type="button" className={PILL} onClick={() => void refetch()}>{m.label_retry()}</button>
      </Note>
    );
  } else if (!closed && (isError || !isFetchedAfterMount || !data)) {
    closed = <Note><p>{m.common_loading()}</p></Note>;
  }
  return (
    <TuneSetupChat
      closed={closed}
      headerActions={headerActions}
      onChanged={onChanged}
      sessionId={experimentId}
      headVersionId={data?.headVersionId ?? null}
      keyTerms={[row.trackName, ...chatCars(row)]}
      onStaleHead={() => void refetch()}
    />
  );
}

function historyKey({ type, lapIds, tune }: ChatRow): unknown[] {
  if (type === "tune") return ["experiment-chat-history", tune?.id];
  return [type === "analyse" ? "lap-chat-history" : "compare-chat-history", ...lapIds];
}

/** One saved chat in the panel of its kind. Give it the thread id as its key. */
export function ChatConversation(props: ChatConversationProps) {
  const { row } = props;
  const queryClient = useQueryClient();
  const [queryKey] = useState(() => historyKey(row));
  useEffect(() => () => {
    // A chat panel reads its messages once, so a cached copy would come back without the last turn.
    queryClient.removeQueries({ queryKey });
  }, [queryClient, queryKey]);
  return row.tune ? <ExperimentConversation {...props} experimentId={row.tune.id} /> : <LapConversation {...props} />;
}
