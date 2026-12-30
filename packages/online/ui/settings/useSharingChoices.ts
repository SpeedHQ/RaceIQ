import type { OnlinePreferences } from "@raceiq/online/contracts";
import { useEffect, useState } from "react";
import { useOnlineHost, useRaceIqOnline } from "../hooks/raceiq-online";
import { onlineErrorMessage } from "../messages";
import { consentReturnUrl } from "./consent-return-url";

const NOTHING_SHARED: OnlinePreferences = { visibility: "private", setupUploads: false };

/** The sharing choices of the signed-in account, with the ones the driver has not saved yet. */
export function useSharingChoices() {
  const { m } = useOnlineHost();
  const online = useRaceIqOnline();
  const { state } = online;
  const [draft, setDraft] = useState<{ accountEpoch: string | undefined; preferences: OnlinePreferences } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const hasDraft = !!draft && draft.accountEpoch === state?.accountEpoch;
  const preferences = hasDraft ? draft.preferences : state?.preferences ?? NOTHING_SHARED;
  const policy = state?.policy.status === "available" ? state.policy : null;
  const needsConsent = state?.consent.status !== "accepted" || !policy || state.consent.versions.termsVersion !== policy.versions.termsVersion || state.consent.versions.privacyVersion !== policy.versions.privacyVersion;
  useEffect(() => { setActionError(null); }, [state?.accountEpoch]);

  async function save(next: OnlinePreferences): Promise<boolean> {
    setDraft({ accountEpoch: state?.accountEpoch, preferences: next });
    setActionError(null);
    const result = await online.setPreferences(next);
    if (!result?.ok || result.state.preferencePersistence !== "confirmed") {
      if (!result || result.ok) setActionError(m.online_preferences_unconfirmed());
      return false;
    }
    setDraft(null);
    return true;
  }

  return {
    online,
    state,
    preferences,
    hasDraft,
    dirty: !state?.preferences || preferences.visibility !== state.preferences.visibility || preferences.setupUploads !== state.preferences.setupUploads,
    policy,
    needsConsent,
    pending: online.isMutating || online.signOutPending,
    failure: actionError ?? (online.commandError ? onlineErrorMessage(online.commandError.code, m) : online.transportError ? m.online_transport_error() : null),
    setActionError,
    change: (next: OnlinePreferences) => setDraft({ accountEpoch: state?.accountEpoch, preferences: next }),
    save,
    openPolicyPage() {
      setActionError(null);
      window.location.assign(consentReturnUrl(window.location));
    },
  };
}
