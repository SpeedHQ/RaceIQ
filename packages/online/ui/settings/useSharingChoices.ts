import type { OnlinePreferences } from "@raceiq/online/contracts";
import { useEffect, useState } from "react";
import { useOnlineHost, useRaceIqOnline } from "../hooks/raceiq-online";
import { onlineErrorMessage } from "../messages";

export type SharingChoices = ReturnType<typeof useSharingChoices>;

/** The sharing choice and the terms of the signed-in account. */
export function useSharingChoices() {
  const { m } = useOnlineHost();
  const online = useRaceIqOnline();
  const { state } = online;
  const accountEpoch = state?.accountEpoch;
  const [unsaved, setUnsaved] = useState<{ accountEpoch: string | undefined; preferences: OnlinePreferences } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const policy = state?.policy.status === "available" ? state.policy : null;
  const needsConsent = state?.consent.status !== "accepted" || !policy || state.consent.versions.termsVersion !== policy.versions.termsVersion || state.consent.versions.privacyVersion !== policy.versions.privacyVersion;
  useEffect(() => { setActionError(null); }, [accountEpoch]);

  function commandFailure(): string | null {
    if (online.commandError) return onlineErrorMessage(online.commandError.code, m);
    return online.transportError ? m.online_transport_error() : null;
  }

  async function save(next: OnlinePreferences): Promise<boolean> {
    setUnsaved({ accountEpoch, preferences: next });
    setActionError(null);
    const result = await online.setPreferences(next);
    if (!result?.ok || result.state.preferencePersistence !== "confirmed") {
      if (!result || result.ok) setActionError(m.online_preferences_unconfirmed());
      return false;
    }
    setUnsaved(null);
    return true;
  }

  async function acceptTerms(): Promise<void> {
    setActionError(null);
    const result = await online.acceptConsent();
    if (!result) setActionError(m.online_transport_error());
  }

  return {
    online,
    state,
    policy,
    needsConsent,
    isSharing: !needsConsent && state?.preferences?.visibility === "public",
    pending: online.isMutating || online.signOutPending,
    failure: actionError ?? commandFailure(),
    setActionError,
    save,
    retrySave: () => save((unsaved?.accountEpoch === accountEpoch ? unsaved?.preferences : undefined) ?? state?.preferences ?? { visibility: "private" }),
    acceptTerms,
  };
}
