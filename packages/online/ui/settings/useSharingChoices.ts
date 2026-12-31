import type { OnlinePreferenceChange, OnlineState } from "@raceiq/online/contracts";
import { useEffect, useState } from "react";
import { useOnlineHost, useRaceIqOnline } from "../hooks/raceiq-online";
import { isOptOut } from "../lib/raceiq-online";
import { onlineErrorMessage } from "../messages";

export type SharingChoices = ReturnType<typeof useSharingChoices>;

const isSaved = (state: OnlineState, change: OnlinePreferenceChange) =>
  ("shareSetups" in change ? state.setupSharing.persistence : state.preferencePersistence) === "confirmed";

/** The sharing choices and the terms of the signed-in account. */
export function useSharingChoices() {
  const { m } = useOnlineHost();
  const online = useRaceIqOnline();
  const { state } = online;
  const accountEpoch = state?.accountEpoch;
  const [unsaved, setUnsaved] = useState<{ accountEpoch: string | undefined; preferences: OnlinePreferenceChange } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const policy = state?.policy.status === "available" ? state.policy : null;
  const needsConsent = state?.consent.status !== "accepted" || !policy || state.consent.versions.termsVersion !== policy.versions.termsVersion || state.consent.versions.privacyVersion !== policy.versions.privacyVersion;
  useEffect(() => { setActionError(null); }, [accountEpoch]);

  function commandFailure(): string | null {
    if (online.commandError) return onlineErrorMessage(online.commandError.code, m);
    return online.transportError ? m.online_transport_error() : null;
  }

  async function save(next: OnlinePreferenceChange): Promise<boolean> {
    setUnsaved({ accountEpoch, preferences: next });
    setActionError(null);
    const result = await online.setPreferences(next);
    if (!result?.ok || !isSaved(result.state, next)) {
      if (!result || result.ok) setActionError("shareSetups" in next ? m.online_setup_share_failed() : m.online_preferences_unconfirmed());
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

  const retryChoice: OnlinePreferenceChange = (unsaved?.accountEpoch === accountEpoch ? unsaved?.preferences : undefined) ?? state?.preferences ?? { visibility: "private" };

  return {
    online,
    state,
    policy,
    needsConsent,
    isSharing: state?.preferences?.visibility === "public",
    pending: online.isMutating || online.signOutPending,
    failure: actionError ?? commandFailure(),
    setActionError,
    save,
    canRetrySave: isOptOut(retryChoice) ? online.canStopSharing : online.canMutate,
    retrySave: () => save(retryChoice),
    acceptTerms,
  };
}
