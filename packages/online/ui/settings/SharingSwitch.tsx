import { useOnlineHost } from "../hooks/raceiq-online";
import type { SharingChoices } from "./useSharingChoices";

/** Turning on is locked while the terms changed and are not accepted again. Turning off is not. */
export function SharingSwitch({ choices }: { choices: SharingChoices }) {
  const { SettingRow, Switch, m } = useOnlineHost();
  const { online, isSharing, needsConsent, pending } = choices;
  return (
    <SettingRow id="online-sharing" htmlFor="online-sharing" label={m.online_share_title()} help={m.online_share_help()}>
      <Switch
        id="online-sharing"
        aria-label={m.online_share_title()}
        checked={isSharing}
        disabled={pending || !(isSharing ? online.canStopSharing : online.canMutate && !needsConsent)}
        onCheckedChange={(checked) => void choices.save({ visibility: checked ? "public" : "private" })}
      />
    </SettingRow>
  );
}

export function SetupSharingSwitch({ choices }: { choices: SharingChoices }) {
  const { Button, SettingRow, Switch, m } = useOnlineHost();
  const { online, state, needsConsent, pending } = choices;
  if (!state) return null;
  const { enabled, persistence } = state.setupSharing;
  const problems = { pending: m.online_setup_share_pending, failed: m.online_setup_share_failed };
  return (
    <div className="space-y-3">
      <SettingRow id="online-setup-sharing" htmlFor="online-setup-sharing" label={m.online_setup_share_title()} help={m.online_setup_share_help()}>
        <Switch
          id="online-setup-sharing"
          aria-label={m.online_setup_share_title()}
          checked={enabled}
          disabled={pending || !(enabled ? online.canStopSharing : online.canMutate && !needsConsent)}
          onCheckedChange={(shareSetups) => void choices.save({ shareSetups })}
        />
      </SettingRow>
      {persistence !== "confirmed" && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p role="status" className="min-w-0 flex-[1_1_16rem] text-app-detail text-status-warning">{problems[persistence]()}</p>
          <Button variant="app-outline" disabled={pending || !online.canStopSharing} onClick={() => void choices.save({ shareSetups: false })}>{m.online_retry_preferences()}</Button>
        </div>
      )}
    </div>
  );
}

export function NotInvitedNotice({ choices }: { choices: SharingChoices }) {
  const { m } = useOnlineHost();
  return choices.state?.invited === false ? <p role="status" className="text-app-detail text-app-text-secondary">{m.online_not_invited()}</p> : null;
}
