import { useOnlineHost } from "../hooks/raceiq-online";
import type { SharingChoices } from "./useSharingChoices";

/** Locked while the terms changed and are not accepted again. */
export function SharingSwitch({ choices }: { choices: SharingChoices }) {
  const { SettingRow, Switch, m } = useOnlineHost();
  const { online, isSharing, needsConsent, pending } = choices;
  return (
    <SettingRow id="online-sharing" htmlFor="online-sharing" label={m.online_share_title()} help={m.online_share_help()}>
      <Switch
        id="online-sharing"
        aria-label={m.online_share_title()}
        checked={isSharing}
        disabled={pending || !online.canMutate || needsConsent}
        onCheckedChange={(checked) => void choices.save({ visibility: checked ? "public" : "private" })}
      />
    </SettingRow>
  );
}

export function NotInvitedNotice({ choices }: { choices: SharingChoices }) {
  const { m } = useOnlineHost();
  return choices.state?.invited === false ? <p role="status" className="text-app-detail text-app-text-secondary">{m.online_not_invited()}</p> : null;
}
