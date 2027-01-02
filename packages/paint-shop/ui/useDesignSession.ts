import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { PaintDesign } from "../contracts";
import { DesignSession, type DesignView } from "./design-session";
import { storeDesign } from "./queries";

/** The edits of one open design. Mount a new component for another design. */
export function useDesignSession(design: PaintDesign): { session: DesignSession; view: DesignView } {
  const queryClient = useQueryClient();
  const [session] = useState(() => new DesignSession(design, (saved) => storeDesign(queryClient, saved)));
  useEffect(() => session.sync(design), [session, design]);
  useEffect(() => () => session.settle(), [session]);
  const view = useSyncExternalStore(session.subscribe, session.read);
  return { session, view };
}
