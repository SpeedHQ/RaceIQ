import type { OnlinePolicy } from "@raceiq/online/contracts";
import { useOnlineHost } from "../hooks/raceiq-online";

const LINK = "rounded text-app-text underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-app-accent";

export function PolicyLinks({ policy }: { policy: Extract<OnlinePolicy, { status: "available" }> }) {
  const { m } = useOnlineHost();
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1 text-app-detail">
      <a className={LINK} href={policy.termsUrl} target="_blank" rel="noopener noreferrer">{m.online_terms()}</a>
      <a className={LINK} href={policy.privacyUrl} target="_blank" rel="noopener noreferrer">{m.online_privacy()}</a>
    </p>
  );
}
