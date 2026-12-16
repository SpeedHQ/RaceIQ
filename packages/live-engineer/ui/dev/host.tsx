import { createContext, useContext, type ReactNode } from "react";
import type { LiveEngineerDevHost } from "../../contracts/dev-host";

const HostContext = createContext<LiveEngineerDevHost | null>(null);

export function LiveEngineerDevProvider({ host, children }: { host: LiveEngineerDevHost; children: ReactNode }) {
  return <HostContext.Provider value={host}>{children}</HostContext.Provider>;
}

export function useLiveEngineerDevHost(): LiveEngineerDevHost {
  const host = useContext(HostContext);
  if (!host) throw new Error("LiveEngineerDevProvider is required");
  return host;
}
