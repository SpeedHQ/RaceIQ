import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { isScreenStandingsEditActive, type ScreenStandingsGame } from "@raceiq/shared/telemetry/live/screen-standings";
import { editLabels } from "./edit-labels";
import { cancelBoardEdit, fetchBoardEdit, startBoardEdit } from "./requests";
import { STANDINGS_STATUS_KEY } from "./useScreenStandings";

const POLL_INTERVAL_MS = 500;

/** The latest edit of a game's board area. It goes on in the game while no page shows it, and is found again here. */
export function useBoardEdit(gameId: ScreenStandingsGame) {
  const queryClient = useQueryClient();
  const idKey = ["screen-standings-edit-id", gameId];
  const { data: editId } = useQuery<string>({ queryKey: idKey, queryFn: skipToken, gcTime: Infinity });
  const statusKey = ["screen-standings-edit", editId];

  async function readEdit(id: string) {
    const status = await fetchBoardEdit(id);
    // The backend stores a saved area itself, so the settings here are old until they are read again.
    if (!isScreenStandingsEditActive(status)) {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.settings }),
        queryClient.invalidateQueries({ queryKey: [STANDINGS_STATUS_KEY] }),
      ]);
    }
    return status;
  }

  const edit = useQuery({
    queryKey: statusKey,
    queryFn: editId === undefined ? skipToken : () => readEdit(editId),
    refetchInterval: ({ state }) => state.data && !isScreenStandingsEditActive(state.data) ? false : POLL_INTERVAL_MS,
  });
  const start = useMutation({
    mutationFn: () => startBoardEdit({ gameId, labels: editLabels(gameId) }),
    onSuccess: (id) => { queryClient.setQueryData(idKey, id); },
  });
  const cancel = useMutation({
    mutationFn: cancelBoardEdit,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: statusKey }),
  });

  const status = editId === undefined ? null : edit.data ?? { state: "waiting" as const };
  const active = status !== null && isScreenStandingsEditActive(status) ? status.state : null;
  return {
    active: start.isPending ? "waiting" : active,
    problem: status?.state === "failed" ? status.problem : null,
    hasRequestFailed: start.isError || (active !== null && (edit.isError || cancel.isError)),
    isCancelling: cancel.isPending,
    start: () => {
      cancel.reset();
      start.mutate();
    },
    cancel: () => { if (editId !== undefined) cancel.mutate(editId); },
  };
}
