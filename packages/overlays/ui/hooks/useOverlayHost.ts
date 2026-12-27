import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { GameId } from "@raceiq/shared/games/ids";
import type { OverlayHostStatus } from "../../contracts/layout";
import { client } from "../rpc";

export const OVERLAY_HOST_QUERY_KEY = ["overlays", "host"] as const;

export interface OverlayHost {
  status: OverlayHostStatus | undefined;
  isLoading: boolean;
  isPending: boolean;
  start: () => void;
  stop: () => void;
  /** `gameId` names the game whose layout to edit; without it the displayed game is edited. */
  setEditing: (editing: boolean, gameId?: GameId) => void;
  setHideHotkey: (hotkey: string) => void;
  suspendHideHotkey: (suspended: boolean) => void;
  hideHotkeyRejected: boolean;
}

function postHideHotkeySuspend(suspended: boolean): void {
  client.api.overlays.host["hide-hotkey"].suspend.$post({ json: { suspended } })
    .catch((error: unknown) => console.error("[Overlays] Could not suspend hide hotkey:", error));
}

export function useOverlayHost(options: { pollMs?: number } = {}): OverlayHost {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: OVERLAY_HOST_QUERY_KEY,
    refetchInterval: options.pollMs,
    queryFn: async (): Promise<OverlayHostStatus> => {
      const res = await client.api.overlays.host.$get();
      if (!res.ok) throw new Error(`overlay host status ${res.status}`);
      return await res.json();
    },
  });
  const onSuccess = (status: OverlayHostStatus) => queryClient.setQueryData(OVERLAY_HOST_QUERY_KEY, status);
  const refresh = () => queryClient.invalidateQueries({ queryKey: OVERLAY_HOST_QUERY_KEY });

  const start = useMutation({
    mutationFn: async (): Promise<OverlayHostStatus> => {
      const res = await client.api.overlays.host.start.$post();
      if (!res.ok) throw new Error(`overlay host start ${res.status}`);
      return await res.json() as OverlayHostStatus;
    },
    onSuccess,
    onError: refresh,
  });
  const stop = useMutation({
    mutationFn: async (): Promise<OverlayHostStatus> => {
      const res = await client.api.overlays.host.stop.$post();
      if (!res.ok) throw new Error(`overlay host stop ${res.status}`);
      return await res.json();
    },
    onSuccess,
    onError: refresh,
  });
  const editing = useMutation({
    mutationFn: async (value: { editing: boolean; gameId?: GameId }): Promise<OverlayHostStatus> => {
      const res = await client.api.overlays.host.editing.$post({ json: value });
      if (!res.ok) throw new Error(`overlay host editing ${res.status}`);
      return await res.json() as OverlayHostStatus;
    },
    onSuccess,
    onError: refresh,
  });
  const hideHotkey = useMutation({
    mutationFn: async (hotkey: string): Promise<OverlayHostStatus> => {
      const res = await client.api.overlays.host["hide-hotkey"].$put({ json: { hotkey } });
      if (!res.ok) throw new Error(`overlay host hide hotkey ${res.status}`);
      return await res.json() as OverlayHostStatus;
    },
    onSuccess,
    onError: refresh,
  });

  return {
    status: query.data,
    isLoading: query.isLoading,
    isPending: start.isPending || stop.isPending || editing.isPending || hideHotkey.isPending,
    start: () => start.mutate(),
    stop: () => stop.mutate(),
    setEditing: (value, gameId) => editing.mutate({ editing: value, gameId }),
    setHideHotkey: (hotkey) => hideHotkey.mutate(hotkey),
    suspendHideHotkey: postHideHotkeySuspend,
    hideHotkeyRejected: hideHotkey.isError,
  };
}
