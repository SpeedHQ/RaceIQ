import type { OnlineErrorCode, OnlineIdentity } from "@raceiq/online/contracts";
import { type FormEvent, useId, useState } from "react";
import { useOnlineHost, type useRaceIqOnline } from "../hooks/raceiq-online";
import { onlineErrorMessage } from "../messages";
import { PILL } from "./SettingsCard";

const MIN_LENGTH = 2;
const MAX_LENGTH = 32;

type DisplayNameFormProps = {
  online: ReturnType<typeof useRaceIqOnline>;
  identity: OnlineIdentity;
  displayName: string;
  disabled: boolean;
  onClose: (saved: boolean) => void;
};

export function DisplayNameForm({ online, identity, displayName, disabled, onClose }: DisplayNameFormProps) {
  const { Button, Input, SettingRow, m } = useOnlineHost();
  const id = useId();
  const [draft, setDraft] = useState(displayName);
  const [failure, setFailure] = useState<string | null>(null);
  const reasonOf = (code: OnlineErrorCode) => code === "invalid_request" ? m.online_name_length() : onlineErrorMessage(code, m);

  async function save(next: string | null) {
    setFailure(null);
    const result = await online.setDisplayName(next);
    if (result?.ok) return onClose(true);
    setFailure(result ? reasonOf(result.error.code) : m.online_transport_error());
    if (result?.error.code === "name_changed_recently") void online.refresh();
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (disabled) return;
    const name = draft.trim();
    if (name === displayName) return onClose(false);
    if (name.length < MIN_LENGTH || name.length > MAX_LENGTH) return setFailure(m.online_name_length());
    void save(name);
  }
  return (
    <form
      noValidate
      onSubmit={submit}
      onKeyDown={(event) => { if (event.key === "Escape" && !online.isMutating) { event.stopPropagation(); onClose(false); } }}
      className="space-y-3"
    >
      <SettingRow id="online-name" htmlFor={id} label={m.online_name_title()} help={<p id={`${id}-help`}>{m.online_name_help()}</p>}>
        <Input
          id={id} value={draft} maxLength={MAX_LENGTH} autoComplete="off" autoFocus className="w-64"
          aria-invalid={failure !== null} aria-describedby={failure ? `${id}-help ${id}-failure` : `${id}-help`}
          onChange={(event) => { setDraft(event.target.value); setFailure(null); }}
        />
      </SettingRow>
      {failure && <p id={`${id}-failure`} role="alert" className="text-app-detail text-status-danger">{failure}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="app-primary" className={PILL} disabled={disabled}>{m.common_save()}</Button>
        {identity.nameChosen && identity.signedInWithDiscord && <Button variant="app-outline" className={PILL} disabled={disabled} onClick={() => void save(null)}>{m.online_name_use_discord()}</Button>}
        <Button variant="app-outline" className={PILL} disabled={online.isMutating} onClick={() => onClose(false)}>{m.online_cancel()}</Button>
      </div>
    </form>
  );
}
