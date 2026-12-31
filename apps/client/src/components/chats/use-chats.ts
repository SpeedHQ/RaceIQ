import { usePendingMetadataRefetchInterval } from "@raceiq/client-platform/hooks/session-queries";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ChatLapSummary, ChatRow } from "@raceiq/shared/integrations/ai/chat-list";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { client } from "@/lib/rpc";

export function useChats(gameId: GameId) {
  const queryClient = useQueryClient();
  const pendingLapRefetchInterval = usePendingMetadataRefetchInterval<ChatLapSummary>();
  const queryKey = ["chats", gameId];
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => (await rpcJson<{ chats: ChatRow[] }>(await client.api.chats.$get({ query: { gameId } }, { init: { signal } }))).chats,
    refetchInterval: ({ state }) => pendingLapRefetchInterval({ state: { data: state.data?.flatMap((row) => row.laps) } }),
    refetchIntervalInBackground: false,
  });

  const refresh = () => void queryClient.invalidateQueries({ queryKey });
  return {
    rows: query.data,
    isFetching: query.isFetching,
    isError: query.isError,
    refresh,
    deleteChat: async (threadId: string) => {
      const response = await client.api.chats[":threadId"].$delete({ param: { threadId: encodeURIComponent(threadId) } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
    },
    /** Takes a deleted chat out of the loaded list, so a list still on its way cannot bring it back. */
    forget: async (threadId: string) => {
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<ChatRow[]>(queryKey, (rows) => rows?.filter((row) => row.threadId !== threadId));
      refresh();
    },
  };
}
