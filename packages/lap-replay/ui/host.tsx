import { createContext, useContext, type ReactNode } from "react";
import type { ReplayHost } from "../contracts/host";

const HostContext = createContext<ReplayHost | null>(null);
export function ReplayProvider({ host, children }: { host: ReplayHost; children: ReactNode }) {
  return <HostContext.Provider value={host}>{children}</HostContext.Provider>;
}
export function useReplayHost(): ReplayHost {
  const host = useContext(HostContext);
  if (!host) throw new Error("ReplayProvider is required");
  return host;
}
