import type { OnlinePreferences } from "@raceiq/online/contracts";
import { useOnlineHost } from "../hooks/raceiq-online";

export function SharingRows({ preferences, disabled, onChange }: { preferences: OnlinePreferences; disabled: boolean; onChange?: (next: OnlinePreferences) => void }) {
  const { SettingRow, Switch, m } = useOnlineHost();
  return <>
    <SettingRow id="online-sharing" htmlFor="online-sharing" label={m.online_share_title()} help={m.online_share_help()}>
      <Switch id="online-sharing" aria-label={m.online_share_title()} checked={preferences.visibility === "public"} disabled={disabled} onCheckedChange={(checked) => onChange?.({ ...preferences, visibility: checked ? "public" : "private" })} />
    </SettingRow>
    <SettingRow id="online-setups" htmlFor="online-setups" label={m.online_setup_title()} help={m.online_setup_desc()}>
      <Switch id="online-setups" aria-label={m.online_setup_title()} checked={preferences.setupUploads} disabled={disabled} onCheckedChange={(checked) => onChange?.({ ...preferences, setupUploads: checked })} />
    </SettingRow>
  </>;
}
