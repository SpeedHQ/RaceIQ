import { createContext, useContext, type ReactNode } from "react";
import type { LiveEngineerHost } from "../contracts/ui-host";

const HostContext = createContext<LiveEngineerHost | null>(null);

export function LiveEngineerProvider({ host, children }: { host: LiveEngineerHost; children: ReactNode }) {
  return <HostContext.Provider value={host}>{children}</HostContext.Provider>;
}

export function useLiveEngineerHost(): LiveEngineerHost {
  const host = useContext(HostContext);
  if (!host) throw new Error("LiveEngineerProvider is missing");
  return host;
}
