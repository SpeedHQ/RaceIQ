import type { OnlineErrorCode } from "@raceiq/online/contracts";
import { ExternalLink, LogOut } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { SiDiscord } from "react-icons/si";
import { useOnlineHost } from "../hooks/raceiq-online";
import { onlineErrorMessage } from "../messages";
import { DriverIdentitySettings } from "./DriverIdentitySettings";
import { PolicyLinks } from "./PolicyLinks";
import { PILL, SettingsCard } from "./SettingsCard";
import { SharedLaps } from "./SharedLaps";
import { SharingRows } from "./SharingRows";
import { useSharingChoices } from "./useSharingChoices";

const ACCOUNT_URL = "https://account.getraceiq.com/";
const MAX_NAME_LENGTH = 80;
const SIGN_IN_AGAIN: readonly OnlineErrorCode[] = ["auth_failed", "auth_cancelled", "external_open_failed"];
const REFRESH: readonly OnlineErrorCode[] = ["stale_state", "policy_changed", "consent_required", "offline", "service_unavailable", "policy_unavailable", "rate_limited"];

type Choices = ReturnType<typeof useSharingChoices>;

function isValidName(name: string): boolean {
  return name !== "" && Array.from(name).length <= MAX_NAME_LENGTH && !/\p{Cc}/u.test(name);
}

function useRetryReady(retryAfter: string | null | undefined): boolean {
  const [ready, setReady] = useState(true);
  useEffect(() => {
    const delay = retryAfter ? Date.parse(retryAfter) - Date.now() : 0;
    setReady(!(delay > 0));
    if (!(delay > 0)) return;
    const timer = window.setTimeout(() => setReady(true), Math.min(delay, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [retryAfter]);
  return ready;
}

function Notice({ role, children, action }: { role: "alert" | "status"; children: ReactNode; action?: ReactNode }) {
  return (
    <SettingsCard className="flex flex-wrap items-center justify-between gap-3">
      <div role={role} className={`min-w-0 flex-[1_1_16rem] space-y-1 text-app-subtext ${role === "alert" ? "text-status-danger" : "text-app-text-secondary"}`}>{children}</div>
      {action}
    </SettingsCard>
  );
}

function Notices({ choices, connected, retryReady }: { choices: Choices; connected: boolean; retryReady: boolean }) {
  const { Button, m } = useOnlineHost();
  const { online, state, pending, failure, preferences } = choices;
  const { commandError } = online;
  const unreachable = !!online.transportError || online.isCachedState;
  function retry() {
    if (!commandError) return;
    if (commandError.code === "preferences_failed") void choices.save(preferences);
    else if (SIGN_IN_AGAIN.includes(commandError.code)) void online.connect();
    else if (REFRESH.includes(commandError.code)) void online.refresh();
  }
  return <>
    {online.isPending && !state && <Notice role="status">{m.online_loading()}</Notice>}
    {unreachable && (
      <Notice role="alert" action={<Button variant="app-outline" className={PILL} disabled={pending} onClick={() => void online.refresh()}>{m.online_retry()}</Button>}>
        <p>{state ? m.online_transport_error() : m.online_service_unavailable()}</p>
      </Notice>
    )}
    {!unreachable && state && state.service !== "available" && <Notice role="status">{m.online_service_unavailable()}</Notice>}
    {failure && !online.transportError && (
      <Notice role="alert" action={commandError?.retryable && <Button variant="app-outline" className={PILL} disabled={!retryReady || pending} onClick={retry}>{m.online_retry()}</Button>}>
        <p>{failure}</p>
        {commandError?.retryAfter && <p>{m.online_retry_after({ timestamp: commandError.retryAfter })}</p>}
      </Notice>
    )}
    {state?.connection.status === "error" && <Notice role="alert">{onlineErrorMessage(state.connection.error.code, m)}</Notice>}
    {connected && state?.policy.status === "unavailable" && <Notice role="alert">{state.policy.error ? onlineErrorMessage(state.policy.error.code, m) : m.online_policy_unavailable()}</Notice>}
  </>;
}

function SignInCard({ choices }: { choices: Choices }) {
  const { Button, SettingRow, m } = useOnlineHost();
  const { online, state, pending } = choices;
  const signingIn = state?.connection.status === "signing_in";
  async function cancel() {
    const result = await online.cancelSignIn();
    if (!result?.ok) choices.setActionError(m.online_transport_error());
  }
  function connect() {
    choices.setActionError(null);
    void online.connect();
  }
  return (
    <SettingsCard className="space-y-6">
      <SettingRow id="online-account" label={m.online_account_title()} help={signingIn ? <p role="status">{m.online_sign_in_waiting()}</p> : m.online_signed_out_help()}>
        {signingIn
          ? <Button variant="app-outline" className={PILL} disabled={pending} onClick={() => void cancel()}>{m.online_cancel()}</Button>
          : <Button variant="app-primary" className={PILL} disabled={pending || !online.canAuthenticate} onClick={connect}><SiDiscord aria-hidden="true" />{m.online_connect()}</Button>}
      </SettingRow>
      {state?.preferences && <SharingRows preferences={state.preferences} disabled />}
    </SettingsCard>
  );
}

function PersistenceNotice({ choices }: { choices: Choices }) {
  const { m } = useOnlineHost();
  const { state, online, hasDraft, dirty } = choices;
  if (!state) return null;
  const confirmed = state.preferencePersistence === "confirmed";
  const values = ({ visibility, setupUploads }: NonNullable<typeof state.preferences>) => ({ visibility: visibility === "public" ? m.online_visibility_public() : m.online_visibility_private(), setup: setupUploads ? m.common_on() : m.common_off() });
  const problems = { pending: m.online_preferences_pending, failed: m.online_preferences_failed, unconfirmed: m.online_preferences_unconfirmed };
  return (
    <div className="space-y-1 text-app-detail text-app-text-secondary">
      {state.preferencePersistence !== "confirmed" && <p role="status" className="text-status-warning">{problems[state.preferencePersistence]()}</p>}
      {!confirmed && state.preferences && <p>{m.online_preferences_effective(values(state.preferences))}</p>}
      {!confirmed && state.persistedPreferences && <p>{m.online_preferences_persisted_values(values(state.persistedPreferences))}</p>}
      {hasDraft && (dirty || online.isMutating || !confirmed || !!online.transportError) && <p role="status">{m.online_draft_only()}</p>}
    </div>
  );
}

function SharingCard({ choices, retryReady }: { choices: Choices; retryReady: boolean }) {
  const { Button, Input, SettingRow, m } = useOnlineHost();
  const { online, state, preferences, pending, needsConsent } = choices;
  const [nameDraft, setNameDraft] = useState<{ accountEpoch: string; value: string } | null>(null);
  if (state?.connection.status !== "connected") return null;
  const { accountEpoch } = state;
  const { displayName } = state.connection.account;
  const name = nameDraft?.accountEpoch === accountEpoch ? nameDraft.value : displayName;
  const nameDirty = name.trim() !== displayName;
  const locked = pending || !online.canMutate || needsConsent;
  const confirmed = state.preferencePersistence === "confirmed";
  const savePreferences = choices.dirty || !confirmed;

  async function save() {
    choices.setActionError(null);
    if (nameDirty) {
      const next = name.trim();
      if (!isValidName(next)) {
        choices.setActionError(m.ob_profile_name_invalid());
        return;
      }
      const result = await online.setDisplayName(next);
      if (!result?.ok) {
        if (!result) choices.setActionError(m.online_transport_error());
        return;
      }
      setNameDraft((current) => current?.accountEpoch === accountEpoch && current.value === name ? null : current);
    }
    if (savePreferences) await choices.save(preferences);
  }
  function saveLabel() {
    if (pending) return m.common_saving();
    return confirmed ? m.common_save() : m.online_retry_preferences();
  }
  return (
    <SettingsCard className="space-y-6">
      <SharingRows preferences={preferences} disabled={locked} onChange={choices.change} />
      <SettingRow id="online-name" htmlFor="online-name" label={m.online_leaderboard_name()}>
        <Input id="online-name" className="w-65 max-w-full" value={name} disabled={locked} autoComplete="off" onChange={(event) => { setNameDraft({ accountEpoch, value: event.currentTarget.value }); choices.setActionError(null); }} />
      </SettingRow>
      <PersistenceNotice choices={choices} />
      {!needsConsent && <Button variant="app-primary" className={PILL} disabled={locked || (!savePreferences && !nameDirty) || !retryReady} onClick={() => void save()}>{saveLabel()}</Button>}
    </SettingsCard>
  );
}

function ConsentCard({ choices }: { choices: Choices }) {
  const { Button, SettingGroup, m } = useOnlineHost();
  return (
    <SettingsCard>
      <SettingGroup title={m.online_reconsent_title()} description={m.online_confirm_policy()}>
        <ul className="list-disc space-y-1 pl-5 text-app-detail text-app-text-secondary">
          <li>{m.online_disclosure_public()}</li><li>{m.online_disclosure_setup()}</li><li>{m.online_disclosure_sanitization()}</li><li>{m.online_community_best_effort()}</li>
        </ul>
        <Button variant="app-primary" className={PILL} disabled={choices.pending || !choices.online.canMutate || !choices.policy} onClick={choices.openPolicyPage}>{m.online_connect_accept()}</Button>
      </SettingGroup>
    </SettingsCard>
  );
}

function AccountCard({ choices }: { choices: Choices }) {
  const { Avatar, AvatarFallback, AvatarImage, Button, SettingRow, m } = useOnlineHost();
  const { online, state, pending } = choices;
  if (state?.connection.status !== "connected") return null;
  const { displayName, discordUsername, avatarUrl } = state.connection.account;
  return (
    <SettingsCard className="flex items-center gap-4">
      <Avatar className="size-11 shrink-0">
        <AvatarImage src={avatarUrl ?? undefined} alt="" />
        <AvatarFallback>{displayName.slice(0, 2).toUpperCase()}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1 break-words">
        <SettingRow id="online-account" label={displayName} help={<><p>{m.online_signed_in_discord()}</p>{discordUsername && <p>{m.online_discord_account_name()}: {discordUsername}</p>}</>}>
          <Button variant="app-outline" className={PILL} disabled={pending} onClick={() => void online.signOut()}><LogOut aria-hidden="true" />{m.online_sign_out()}</Button>
          <a href={ACCOUNT_URL} target="_blank" rel="noopener noreferrer" className="inline-flex h-9.5 items-center gap-1.5 rounded-full border border-app-border-input px-4.5 text-app-subtext font-medium text-app-text-secondary outline-none hover:text-app-text focus-visible:ring-2 focus-visible:ring-app-accent">
            {m.online_manage_account()}<ExternalLink aria-hidden="true" className="size-4" />
          </a>
        </SettingRow>
      </div>
    </SettingsCard>
  );
}

function SignOutNotice({ choices }: { choices: Choices }) {
  const { Button, m } = useOnlineHost();
  const { online } = choices;
  const failed = !!online.transportError || !!online.commandError;
  return (
    <Notice role={failed ? "alert" : "status"} action={<Button variant="app-outline" className={PILL} disabled={online.isMutating || online.signOutPending} onClick={() => void online.signOut()}>{m.online_retry_signout()}</Button>}>
      {failed ? m.online_signout_unknown() : m.online_signout_pending()}
    </Notice>
  );
}

export function OnlineSection() {
  const { m } = useOnlineHost();
  const choices = useSharingChoices();
  const { online, state, policy, pending, needsConsent } = choices;
  const retryReady = useRetryReady(online.commandError?.retryAfter);
  if (online.accountHidden) return <SignOutNotice choices={choices} />;
  const connected = state?.connection.status === "connected";
  return (
    <div className="space-y-3.5" aria-busy={pending}>
      <Notices choices={choices} connected={connected} retryReady={retryReady} />
      {connected ? <SharingCard choices={choices} retryReady={retryReady} /> : <SignInCard choices={choices} />}
      {connected && needsConsent && <ConsentCard choices={choices} />}
      <SharedLaps />
      {connected && <AccountCard choices={choices} />}
      <DriverIdentitySettings />
      <footer className="space-y-2 px-4.5 text-app-detail text-app-text-secondary @min-[640px]/workspace:px-5.5">
        {connected && <><p>{m.online_future_transfers_note()}</p><p>{m.online_summary_aggregate_note()}</p></>}
        {policy && <PolicyLinks policy={policy} />}
      </footer>
    </div>
  );
}
