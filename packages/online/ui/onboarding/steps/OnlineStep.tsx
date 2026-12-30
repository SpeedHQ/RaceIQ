import { useOnlineHost } from "../../hooks/raceiq-online";
import { PolicyLinks } from "../../settings/PolicyLinks";
import { NotInvitedNotice, SharingSwitch } from "../../settings/SharingSwitch";
import { useSharingChoices } from "../../settings/useSharingChoices";

const ACTION = "h-11 !rounded-full px-6 text-app-body";

/** Asks whether to share laps, once the wizard's driver is signed in. */
export function OnlineStep({ onSkip, onComplete }: { onSkip: () => void; onComplete?: () => void }) {
  const { Button, m } = useOnlineHost();
  const choices = useSharingChoices();
  const { online, state, policy, needsConsent, pending, failure } = choices;
  const connected = state?.connection.status === "connected" && !online.accountHidden;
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
        <SharingSwitch choices={choices} />
        <NotInvitedNotice choices={choices} />
        {policy && <PolicyLinks policy={policy} />}
        {needsConsent && <p className="text-app-detail text-app-text-secondary">{m.online_confirm_policy()}</p>}
        <div className="flex flex-wrap justify-between gap-3">
          <Button variant="app-outline" className={ACTION} disabled={pending} onClick={onSkip}>{m.ob_continue_offline()}</Button>
          {needsConsent
            ? <Button variant="app-primary" className={ACTION} disabled={pending || !online.canMutate} onClick={() => void choices.acceptTerms()}>{m.online_connect_accept()}</Button>
            : <Button variant="app-primary" className={ACTION} disabled={pending} onClick={onComplete}>{m.common_next()}</Button>}
        </div>
      </>}
    </div>
  );
}
