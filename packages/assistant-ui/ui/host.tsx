import { createContext, useContext, type ReactNode } from "react";
import type { AssistantUiHost } from "../contracts";

const HostContext = createContext<AssistantUiHost | null>(null);
export function AssistantUiProvider({ host, children }: { host: AssistantUiHost; children: ReactNode }) {
  return <HostContext.Provider value={host}>{children}</HostContext.Provider>;
}
export function useAssistantUiHost(): AssistantUiHost {
  const host = useContext(HostContext);
  if (!host) throw new Error("AssistantUiProvider is required");
  return host;
}
