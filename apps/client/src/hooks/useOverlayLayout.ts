import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { OverlayLayoutV1 } from "@raceiq/shared/overlays/layout";
import { client } from "../lib/rpc";
import { errorFromResponse } from "../lib/rpc-error";

export const OVERLAY_LAYOUT_QUERY_KEY = ["overlays", "layout"] as const;

export function useOverlayLayout() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: OVERLAY_LAYOUT_QUERY_KEY,
    retry: false,
    queryFn: async (): Promise<OverlayLayoutV1> => {
      const res = await client.api.overlays.layout.$get();
      if (!res.ok) throw await errorFromResponse(res);
      return res.json() as Promise<OverlayLayoutV1>;
    },
  });
  const save = useMutation({
    mutationFn: async (layout: OverlayLayoutV1): Promise<OverlayLayoutV1> => {
      const res = await client.api.overlays.layout.$put({ json: layout });
      if (!res.ok) throw await errorFromResponse(res);
      return res.json() as Promise<OverlayLayoutV1>;
    },
    onSuccess: (stored) => {
      queryClient.setQueryData(OVERLAY_LAYOUT_QUERY_KEY, stored);
    },
  });
  /** Older servers without the layout route answer 404: hide the editor. */
  const unavailable = (query.error as { status?: number } | null)?.status === 404;
  return { query, save, unavailable };
}
