import { useOnlineHost } from "../../hooks/raceiq-online";
import { PolicyLinks } from "../../settings/PolicyLinks";
import { SharingRows } from "../../settings/SharingRows";
import { useSharingChoices } from "../../settings/useSharingChoices";

const ACTION = "h-11 !rounded-full px-6 text-app-body";

/** Asks what to share, once the wizard's driver is signed in. */
export function OnlineStep({ onSkip, onComplete }: { onSkip: () => void; onComplete?: () => void }) {
  const { Button, m } = useOnlineHost();
  const choices = useSharingChoices();
  const { online, state, policy, needsConsent, pending, failure, preferences } = choices;
  const connected = state?.connection.status === "connected" && !online.accountHidden;
  async function complete() {
    if (needsConsent) choices.openPolicyPage();
    else if (await choices.save(preferences)) onComplete?.();
  }
  return (
    <div className="space-y-4.5" aria-busy={pending}>
      {failure && <p role="alert" className="text-app-subtext text-status-danger">{failure}</p>}
      {!connected && !failure && <p role="status" className="text-app-subtext text-app-text-secondary">{m.online_loading()}</p>}
      {state?.policy.status === "unavailable" && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p role="alert" className="min-w-0 flex-[1_1_16rem] text-app-subtext text-status-danger">{m.online_policy_unavailable()}</p>
          <Button variant="app-outline" className={ACTION} disabled={pending} onClick={() => void online.refresh()}>{m.online_retry()}</Button>
        </div>
      )}
      {connected && <>
        <SharingRows preferences={preferences} disabled={pending || !online.canMutate} onChange={choices.change} />
        <ul className="list-disc space-y-1 pl-5 text-app-detail text-app-text-secondary">
          <li>{m.online_disclosure_public()}</li><li>{m.online_future_transfers_note()}</li><li>{m.online_disclosure_setup()}</li><li>{m.online_disclosure_sanitization()}</li><li>{m.online_summary_aggregate_note()}</li><li>{m.online_community_best_effort()}</li>
        </ul>
        {policy && <PolicyLinks policy={policy} />}
        {needsConsent && <p className="text-app-detail text-app-text-secondary">{m.online_confirm_policy()}</p>}
        <div className="flex flex-wrap justify-between gap-3">
          <Button variant="app-outline" className={ACTION} disabled={pending} onClick={onSkip}>{m.ob_continue_offline()}</Button>
          <Button variant="app-primary" className={ACTION} disabled={pending || !online.canMutate || !policy || state.service !== "available"} onClick={() => void complete()}>{needsConsent ? m.online_connect_accept() : m.common_next()}</Button>
        </div>
      </>}
    </div>
  );
}
