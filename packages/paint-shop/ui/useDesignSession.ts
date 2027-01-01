import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { PaintDesign } from "../contracts";
import { DesignSession, type DesignView } from "./design-session";
import { storeDesign } from "./queries";

const noDesign = () => () => {};
const nothing = () => undefined;

/** The open design's edits. Each design keeps its own, so switching away never drops or mixes a save. */
export function useDesignSession(design: PaintDesign | undefined): { session: DesignSession | undefined; view: DesignView | undefined } {
  const queryClient = useQueryClient();
  const [sessions] = useState(() => new Map<string, DesignSession>());
  let session = design && sessions.get(design.id);
  if (design && !session) {
    session = new DesignSession(design, (saved) => storeDesign(queryClient, saved));
    sessions.set(design.id, session);
  }
  useEffect(() => {
    if (design) session?.sync(design);
  }, [session, design]);
  useEffect(() => () => session?.settle(), [session]);
  const view = useSyncExternalStore(session?.subscribe ?? noDesign, session?.read ?? nothing);
  return { session, view };
}
