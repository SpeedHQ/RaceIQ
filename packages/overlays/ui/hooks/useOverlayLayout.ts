import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { EMPTY_OVERLAY_LAYOUT, type OverlayLayoutV1 } from "../../contracts/layout";
import { effectiveLayout, isDirty, layoutsEqual } from "../lib/overlay-layout-edit";
import { errorFromResponse } from "@raceiq/client-platform/rpc/rpc-error";
import { client } from "../rpc";

export const OVERLAY_LAYOUT_QUERY_KEY = ["overlays", "layout"] as const;

function useOverlayLayout() {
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

/** Unsaved edits on top of the stored layout; the draft is saved exactly as shown. */
export function useOverlayLayoutDraft() {
  const { query, save, unavailable } = useOverlayLayout();
  const [draft, setDraft] = useState<OverlayLayoutV1 | null>(null);
  /** Server layout when the first edit began; used to flag remote changes. */
  const [base, setBase] = useState<OverlayLayoutV1 | null>(null);
  const server = query.data ?? EMPTY_OVERLAY_LAYOUT;
  const layout = effectiveLayout(draft, server);
  const dirty = isDirty(draft, server);

  function edit(change: (current: OverlayLayoutV1) => OverlayLayoutV1) {
    if (draft === null) setBase(server);
    setDraft(change(layout));
    save.reset();
  }
  function discard() {
    setDraft(null);
    setBase(null);
    save.reset();
  }
  function submit(onSaved?: () => void) {
    save.mutate(layout, { onSuccess: () => { setDraft(null); setBase(null); onSaved?.(); } });
  }

  return {
    query,
    save,
    unavailable,
    layout,
    dirty,
    hasDraft: draft !== null,
    remoteChanged: dirty && base !== null && !layoutsEqual(base, server),
    edit,
    discard,
    submit,
  };
}
