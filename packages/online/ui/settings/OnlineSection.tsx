import type { OnlineErrorCode } from "@raceiq/online/contracts";
import { ExternalLink, LogIn, LogOut } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useOnlineHost } from "../hooks/raceiq-online";
import { onlineErrorMessage } from "../messages";
import { AccountData } from "./AccountData";
import { DisplayNameForm } from "./DisplayNameForm";
import { DriverIdentitySettings } from "./DriverIdentitySettings";
import { PolicyLinks } from "./PolicyLinks";
import { PILL, SettingsCard } from "./SettingsCard";
import { SharedLaps } from "./SharedLaps";
import { NotInvitedNotice, SetupSharingSwitch, SharingSwitch } from "./SharingSwitch";
import { type SharingChoices, useSharingChoices } from "./useSharingChoices";

const ACCOUNT_URL = "https://online.getraceiq.com/account";
const SIGN_IN_AGAIN: readonly OnlineErrorCode[] = ["auth_failed", "auth_cancelled", "external_open_failed"];
const REFRESH: readonly OnlineErrorCode[] = ["stale_state", "policy_changed", "consent_required", "offline", "service_unavailable", "policy_unavailable", "rate_limited"];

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

function CommandFailure({ choices }: { choices: SharingChoices }) {
  const { Button, m } = useOnlineHost();
  const { online, pending, failure } = choices;
  const { commandError } = online;
  const retryReady = useRetryReady(commandError?.retryAfter);
  function retry() {
    if (!commandError) return;
    if (commandError.code === "preferences_failed") void choices.retrySave();
    else if (SIGN_IN_AGAIN.includes(commandError.code)) void online.connect();
    else if (REFRESH.includes(commandError.code)) void online.refresh();
  }
  if (!failure || online.transportError) return null;
  return (
    <Notice role="alert" action={commandError?.retryable && <Button variant="app-outline" className={PILL} disabled={!retryReady || pending} onClick={retry}>{m.online_retry()}</Button>}>
      <p>{failure}</p>
      {commandError?.retryAfter && <p>{m.online_retry_after({ timestamp: commandError.retryAfter })}</p>}
    </Notice>
  );
}

function Notices({ choices, connected }: { choices: SharingChoices; connected: boolean }) {
  const { Button, m } = useOnlineHost();
  const { online, state, pending } = choices;
  const { commandError } = online;
  const unreachable = !!online.transportError || online.isCachedState;
  const connectionError = state?.connection.status === "error" ? state.connection.error : null;
  return <>
    {online.isPending && !state && <Notice role="status">{m.online_loading()}</Notice>}
    {unreachable && (
      <Notice role="alert" action={<Button variant="app-outline" className={PILL} disabled={pending} onClick={() => void online.refresh()}>{m.online_retry()}</Button>}>
        <p>{m.online_transport_error()}</p>
      </Notice>
    )}
    {!unreachable && state && state.service !== "available" && <Notice role="status">{state.service === "offline" ? m.online_error_offline() : m.online_service_unavailable()}</Notice>}
    <CommandFailure choices={choices} />
    {connectionError && !state?.accountBlocked && connectionError.code !== commandError?.code && <Notice role="alert">{onlineErrorMessage(connectionError.code, m)}</Notice>}
    {connected && state?.policy.status === "unavailable" && <Notice role="alert">{m.online_policy_unavailable()}</Notice>}
  </>;
}

function SignInCard({ choices }: { choices: SharingChoices }) {
  const { Button, SettingRow, m } = useOnlineHost();
  const { online, state, pending } = choices;
  const signingIn = state?.connection.status === "signing_in";
  async function cancel() {
    const result = await online.cancelSignIn();
    if (!result) choices.setActionError(m.online_transport_error());
  }
  function connect() {
    choices.setActionError(null);
    void online.connect();
  }
  return (
    <SettingsCard>
      <SettingRow id="online-account" label={m.online_account_title()} help={signingIn ? <p role="status">{m.online_sign_in_waiting()}</p> : m.online_signed_out_help()}>
        {signingIn
          ? <Button variant="app-outline" className={PILL} disabled={pending} onClick={() => void cancel()}>{m.online_cancel()}</Button>
          : <Button variant="app-primary" className={PILL} disabled={pending || !online.canAuthenticate} onClick={connect}><LogIn aria-hidden="true" />{m.online_connect()}</Button>}
      </SettingRow>
    </SettingsCard>
  );
}

function UnsavedChoice({ choices }: { choices: SharingChoices }) {
  const { Button, m } = useOnlineHost();
  const { state, pending, needsConsent } = choices;
  if (!state || needsConsent || state.preferencePersistence === "confirmed") return null;
  const problems = { pending: m.online_preferences_pending, failed: m.online_preferences_failed, unconfirmed: m.online_preferences_unconfirmed };
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p role="status" className="min-w-0 flex-[1_1_16rem] text-app-detail text-status-warning">{problems[state.preferencePersistence]()}</p>
      <Button variant="app-outline" className={PILL} disabled={pending || !choices.canRetrySave} onClick={() => void choices.retrySave()}>{m.online_retry_preferences()}</Button>
    </div>
  );
}

function ChangedTerms({ choices }: { choices: SharingChoices }) {
  const { Button, SettingGroup, m } = useOnlineHost();
  const { online, pending, policy } = choices;
  return (
    <SettingGroup title={m.online_reconsent_title()} description={m.online_confirm_policy()}>
      <Button variant="app-primary" className={PILL} disabled={pending || !online.canMutate || !policy} onClick={() => void choices.acceptTerms()}>{m.online_connect_accept()}</Button>
    </SettingGroup>
  );
}

function SharingCard({ choices }: { choices: SharingChoices }) {
  return (
    <SettingsCard className="space-y-6">
      <SharingSwitch choices={choices} />
      <NotInvitedNotice choices={choices} />
      <UnsavedChoice choices={choices} />
      <SetupSharingSwitch choices={choices} />
      {choices.needsConsent && choices.policy && <ChangedTerms choices={choices} />}
      {choices.policy && <PolicyLinks policy={choices.policy} />}
    </SettingsCard>
  );
}

function AccountCard({ choices, onDeleted }: { choices: SharingChoices; onDeleted: () => void }) {
  const { Avatar, AvatarFallback, AvatarImage, Button, SettingRow, getLocale, m } = useOnlineHost();
  const { online, state, pending } = choices;
  const [nameStep, setNameStep] = useState<"idle" | "editing" | "closed" | "saved">("idle");
  if (state?.connection.status !== "connected") return null;
  const { displayName, avatarUrl } = state.connection.account;
  const { identity } = state;
  const editing = identity !== null && nameStep === "editing";
  const lockedUntil = identity?.nextNameChangeAt && Date.parse(identity.nextNameChangeAt) > Date.now() ? identity.nextNameChangeAt : null;
  const nameDisabled = pending || !online.canMutate || lockedUntil !== null;
  return (
    <SettingsCard className="space-y-5">
      <div className="flex items-center gap-4">
        <Avatar className="size-11 shrink-0">
          <AvatarImage src={avatarUrl ?? undefined} alt="" />
          <AvatarFallback>{displayName.slice(0, 2).toUpperCase()}</AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1 break-words">
          <SettingRow id="online-account" label={displayName} help={<>
            <p className="break-words">{identity?.email ? m.online_signed_in_as({ email: identity.email }) : m.online_signed_in()}</p>
            {identity && !identity.signedInWithDiscord && !identity.nameChosen && <p>{m.online_name_pick()}</p>}
            {nameStep === "saved" && <p role="status">{m.online_name_saved()}</p>}
            {lockedUntil && <p>{m.online_name_locked({ date: new Intl.DateTimeFormat(getLocale(), { dateStyle: "long" }).format(new Date(lockedUntil)) })}</p>}
          </>}>
            {identity && !editing && <Button variant="app-outline" className={PILL} autoFocus={nameStep === "closed"} disabled={nameDisabled} onClick={() => setNameStep("editing")}>{m.online_name_edit()}</Button>}
            <Button variant="app-outline" className={PILL} disabled={pending} onClick={() => void online.signOut()}><LogOut aria-hidden="true" />{m.online_sign_out()}</Button>
            <a href={ACCOUNT_URL} target="_blank" rel="noopener noreferrer" className="inline-flex h-9.5 items-center gap-1.5 rounded-full border border-app-border-input px-4.5 text-app-subtext font-medium text-app-text-secondary outline-none hover:text-app-text focus-visible:ring-2 focus-visible:ring-app-accent">
              {m.online_manage_account()}<ExternalLink aria-hidden="true" className="size-4" />
            </a>
          </SettingRow>
        </div>
      </div>
      {editing && <DisplayNameForm online={online} identity={identity} displayName={displayName} disabled={nameDisabled} onClose={(saved) => setNameStep(saved ? "saved" : "closed")} />}
      <AccountData choices={choices} onDeleted={onDeleted} />
    </SettingsCard>
  );
}

function BlockedAccountCard({ choices, onDeleted }: { choices: SharingChoices; onDeleted: () => void }) {
  const { Button, SettingRow, m } = useOnlineHost();
  return (
    <SettingsCard className="space-y-5">
      <SettingRow id="online-account" label={m.online_account_title()} help={m.online_account_blocked()}>
        <Button variant="app-outline" className={PILL} disabled={choices.pending} onClick={() => void choices.online.signOut()}><LogOut aria-hidden="true" />{m.online_sign_out()}</Button>
      </SettingRow>
      <AccountData choices={choices} onDeleted={onDeleted} />
    </SettingsCard>
  );
}

function SignOutNotice({ choices }: { choices: SharingChoices }) {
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
  const { online, state, policy, pending } = choices;
  const [deleted, setDeleted] = useState(false);
  if (online.accountHidden) return <SignOutNotice choices={choices} />;
  const connected = state?.connection.status === "connected";
  const blocked = state?.accountBlocked === true;
  return (
    <div className="space-y-3.5" aria-busy={pending}>
      <Notices choices={choices} connected={connected} />
      {deleted && !connected && <Notice role="status">{m.online_delete_account_done()}</Notice>}
      {connected && <SharingCard choices={choices} />}
      {blocked && <BlockedAccountCard choices={choices} onDeleted={() => setDeleted(true)} />}
      {!connected && !blocked && <SignInCard choices={choices} />}
      <SharedLaps />
      {connected && <AccountCard choices={choices} onDeleted={() => setDeleted(true)} />}
      <DriverIdentitySettings />
      {!connected && policy && <footer className="px-4.5 @min-[640px]/workspace:px-5.5"><PolicyLinks policy={policy} /></footer>}
    </div>
  );
}
