
import { createContext, createElement, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { CancelledError, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { CancelSignInInput, ConnectResult, ConsentInput, ExportAccountResult, OnlineCommandResult, OnlineError, OnlineMutationContext, OnlinePreferenceChange, OnlineState, RaceIqOnlinePort } from "@raceiq/online/contracts";
import type { OnlineUiHost } from "../../contracts/ui-host";
import { clearOnlineStateCache, readOnlineStateCache, writeOnlineStateCache } from "../lib/raceiq-online-state-cache";
import { isCurrentOnlineGeneration, isOnlineStateRevisionCurrent, isOptOut, isSignInUrl, OnlineTransportFailure } from "../lib/raceiq-online";
import { queryKeys } from "./query-keys";

interface Snapshot { state?: OnlineState; isCachedState: boolean; generation: number; signOutPending: boolean; accountHidden: boolean; mutations: number; commandError: OnlineError | null; transportError: OnlineTransportFailure | null; }
interface OnlineSession { snapshot: Snapshot; listeners: Set<() => void>; signInPollingUntil?: number; }
const sessions = new WeakMap<QueryClient, WeakMap<RaceIqOnlinePort, OnlineSession>>();
function getSession(qc: QueryClient, host: OnlineUiHost): OnlineSession {
  let byPort = sessions.get(qc);
  if (!byPort) { byPort = new WeakMap(); sessions.set(qc, byPort); }
  let session = byPort.get(host.port);
  if (!session) {
    const cached = host.cacheOnlineState ? readOnlineStateCache() : undefined;
    session = { snapshot: { state: cached, isCachedState: !!cached, generation: 0, signOutPending: false, accountHidden: false, mutations: 0, commandError: null, transportError: null }, listeners: new Set() };
    byPort.set(host.port, session);
  }
  return session;
}
function update(session: OnlineSession, change: Partial<Snapshot>): void { session.snapshot = { ...session.snapshot, ...change }; for (const listener of session.listeners) listener(); }
const HostContext = createContext<OnlineUiHost | null>(null);
export function RaceIqOnlineProvider({ host, children }: { host: OnlineUiHost; children: ReactNode }) {
  return createElement(HostContext.Provider, { value: host, children });
}
function useOnlineContext() {
  const host = useContext(HostContext);
  if (!host) throw new Error("RaceIqOnlineProvider is missing");
  return host;
}
export function useOnlineHost(): OnlineUiHost {
  return useOnlineContext();
}
/** The desktop app has no tabs: its window hands every new page to the default browser. */
export const isDesktopApp = () => "isTauri" in window;
function openBlankTab(): Window | null {
  let tab: Window | null = null;
  try { tab = window.open("about:blank", "_blank"); } catch { /* blocked */ }
  if (tab) tab.opener = null;
  return tab;
}
/** False when the address is not RaceIQ's sign-in page, or no window could show it. */
function openSignInPage(authorizationUrl: string, authOrigin: string | null, popup: Window | null): boolean {
  try {
    const url = new URL(authorizationUrl);
    if (!isSignInUrl(url, authOrigin)) return false;
    if (isDesktopApp()) window.open(url.href, "_blank");
    else if (!popup || popup.closed) return false;
    else popup.location.replace(url.href);
    return true;
  } catch { return false; }
}
const transport = (error: unknown) => error instanceof OnlineTransportFailure ? error : new OnlineTransportFailure("backend_unreachable");

function accountPermissions(state: OnlineState | undefined, snapshot: Snapshot, transportError: OnlineTransportFailure | null) {
  const canAuthenticate = !!state && !snapshot.isCachedState && !transportError && !snapshot.signOutPending && !snapshot.accountHidden;
  /** RaceIQ keeps an opt-out on this PC and sends it later, so it needs neither the server nor the current terms. */
  const canStopSharing = !!state && canAuthenticate && state.connection.status === "connected";
  const canMutate = canStopSharing && state.service === "available" && state.policy.status === "available";
  return { canAuthenticate, canStopSharing, canMutate };
}

export function useRaceIqOnline(options: { enabled?: boolean } = {}) {
  const host = useOnlineContext();
  const port = host.port;
  const qc = useQueryClient();
  const session = getSession(qc, host);
  const visibility = useMemo(() => {
    let visible = typeof document === "undefined" || document.visibilityState === "visible";
    const listeners = new Set<() => void>();
    const onChange = () => { visible = document.visibilityState === "visible"; for (const listener of listeners) listener(); };
    return {
      get: () => visible,
      subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
      connect: () => { if (typeof document !== "undefined") document.addEventListener("visibilitychange", onChange); },
      disconnect: () => { if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onChange); },
    };
  }, []);
  useEffect(() => { visibility.connect(); return visibility.disconnect; }, [visibility]);
  const isVisible = useSyncExternalStore(visibility.subscribe, visibility.get, () => true);
  const snapshot = useSyncExternalStore(
    (listener) => { session.listeners.add(listener); return () => session.listeners.delete(listener); },
    () => session.snapshot,
    () => session.snapshot,
  );
  const switchAccount = (next: OnlineState): void => {
    session.signInPollingUntil = next.connection.status === "signing_in" ? Date.now() + 120_000 : undefined;
    if (host.cacheOnlineState) {
      clearOnlineStateCache();
      writeOnlineStateCache(next);
    }
    update(session, { generation: session.snapshot.generation + 1, state: next, isCachedState: false, signOutPending: false, transportError: null });
    void qc.cancelQueries({ queryKey: ["raceiq-online"] });
    void qc.removeQueries({ queryKey: ["raceiq-online", "state"] });
  };
  const applyFirstState = (next: OnlineState): void => {
    if (next.connection.status === "signing_in") session.signInPollingUntil = Date.now() + 120_000;
    if (host.cacheOnlineState) writeOnlineStateCache(next);
    update(session, { generation: session.snapshot.generation + 1, state: next, isCachedState: false, transportError: null });
  };
  const applyState = (next: OnlineState): boolean => {
    const current = session.snapshot;
    const prior = current.state;
    if (current.signOutPending || current.accountHidden) return false;
    if (!isOnlineStateRevisionCurrent(current.isCachedState && current.generation === 0 ? undefined : prior, next)) return false;
    if (!prior) {
      applyFirstState(next);
      return true;
    }
    if (prior.accountEpoch !== next.accountEpoch) {
      switchAccount(next);
      return true;
    }
    if (next.connection.status === "signing_in" && prior.connection.status !== "signing_in") session.signInPollingUntil = Date.now() + 120_000;
    if (next.connection.status !== "signing_in") session.signInPollingUntil = undefined;
    if (host.cacheOnlineState) writeOnlineStateCache(next);
    update(session, { state: next, generation: current.generation || 1, isCachedState: false, transportError: null });
    return true;
  };
  const acceptCommandState = (next: OnlineState): void => {
    if (applyState(next)) qc.setQueryData(queryKeys.raceIqOnlineState(next.accountEpoch), next);
  };
  const stateQuery = useQuery({
    queryKey: queryKeys.raceIqOnlineState(snapshot.state?.accountEpoch ?? null),
    queryFn: async () => {
      const generation = session.snapshot.generation;
      try {
        const response = await port.getState();
        if (!isCurrentOnlineGeneration(generation, session.snapshot.generation) || !applyState(response)) throw new CancelledError({ silent: true });
        return response;
      } catch (error) {
        if (error instanceof CancelledError) throw error;
        if (isCurrentOnlineGeneration(generation, session.snapshot.generation)) update(session, { transportError: transport(error), isCachedState: !!session.snapshot.state });
        throw error;
      }
    },
    enabled: options.enabled !== false && isVisible && !snapshot.signOutPending && !snapshot.accountHidden,
    refetchInterval: (query) => {
      if (!isVisible) return false;
      const current = query.state.data;
      if (current?.connection.status === "signing_in") return session.signInPollingUntil && Date.now() < session.signInPollingUntil ? 2_000 : 30_000;
      return current?.sync.status === "running" || current?.publicationWithdrawal.status === "pending" ? 2_000 : 30_000;
    },
    refetchIntervalInBackground: false,
    retry: (count, error) => count < 1 && error instanceof OnlineTransportFailure && error.retryable,
    refetchOnWindowFocus: true,
  });
  useEffect(() => {
    const onFocus = () => { void stateQuery.refetch(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [stateQuery.refetch]);
  const refresh = async (): Promise<OnlineState | undefined> => {
    if (session.snapshot.accountHidden || session.snapshot.signOutPending) return undefined;
    const generation = session.snapshot.generation;
    try {
      const response = await port.getState();
      if (!isCurrentOnlineGeneration(generation, session.snapshot.generation) || !applyState(response)) return undefined;
      qc.setQueryData(queryKeys.raceIqOnlineState(response.accountEpoch), response);
      return response;
    } catch (error) {
      if (isCurrentOnlineGeneration(generation, session.snapshot.generation)) update(session, { transportError: transport(error), isCachedState: !!session.snapshot.state });
      return undefined;
    }
  };
  const mutate = async <R extends OnlineCommandResult | ConnectResult>(action: () => Promise<R>, { allowObservedConnect = false, reportError = true } = {}): Promise<R | undefined> => {
    const generation = session.snapshot.generation;
    update(session, { mutations: session.snapshot.mutations + 1, commandError: null, transportError: null });
    try {
      const response = await action();
      const observedConnect = allowObservedConnect && response.ok && !session.snapshot.signOutPending && !session.snapshot.accountHidden
        && response.state.connection.status === "signing_in" && session.snapshot.state?.accountEpoch === response.state.accountEpoch
        && session.snapshot.state.connection.status === "signing_in" && session.snapshot.state.connection.flowId === response.state.connection.flowId;
      if (!isCurrentOnlineGeneration(generation, session.snapshot.generation) && !observedConnect) return undefined;
      if (response.ok) acceptCommandState(response.state);
      else {
        if (reportError) update(session, { commandError: response.error });
        if (response.error.code === "stale_state") { await refresh(); return response; }
        acceptCommandState(response.state);
      }
      return response;
    } catch (error) {
      if (isCurrentOnlineGeneration(generation, session.snapshot.generation)) update(session, { transportError: transport(error), isCachedState: !!session.snapshot.state });
      return undefined;
    } finally { update(session, { mutations: Math.max(0, session.snapshot.mutations - 1) }); }
  };
  const context = (): OnlineMutationContext | undefined => session.snapshot.state ? { expectedRevision: session.snapshot.state.revision, accountEpoch: session.snapshot.state.accountEpoch } : undefined;
  const hasFreshState = () => !session.snapshot.isCachedState && !session.snapshot.transportError && !!session.snapshot.state;
  const cancelUnopenedSignIn = async ({ state, flowId }: Extract<ConnectResult, { ok: true }>): Promise<void> => {
    const cancel: CancelSignInInput = { expectedRevision: state.revision, accountEpoch: state.accountEpoch, flowId };
    const cancellationGeneration = session.snapshot.generation;
    try {
      const cancelled = await port.cancelSignIn(cancel);
      if (!isCurrentOnlineGeneration(cancellationGeneration, session.snapshot.generation)) return;
      acceptCommandState(cancelled.state);
    } catch (error) {
      if (!isCurrentOnlineGeneration(cancellationGeneration, session.snapshot.generation)) return;
      update(session, { transportError: transport(error) });
    }
    update(session, { commandError: { code: "external_open_failed", retryable: false, retryAfter: null } });
  };
  const isConnectBlocked = () => session.snapshot.accountHidden || session.snapshot.signOutPending || session.snapshot.mutations > 0;
  const startSignIn = async (popup: Window | null): Promise<ConnectResult | undefined> => {
    if (!context()) await refresh();
    const ctx = context();
    const result = ctx && await mutate(() => port.connect({ ...ctx, browserReturnTo: window.location.href }), { allowObservedConnect: true });
    if (result?.ok && openSignInPage(result.authorizationUrl, host.authOrigin, popup)) return result;
    popup?.close();
    if (!result?.ok) return result;
    await cancelUnopenedSignIn(result);
    return undefined;
  };
  const connect = async (): Promise<ConnectResult | undefined> => {
    if (isConnectBlocked()) return undefined;
    if (!hasFreshState()) await refresh();
    if (!hasFreshState()) return undefined;
    const popup = isDesktopApp() ? null : openBlankTab();
    update(session, { mutations: session.snapshot.mutations + 1 });
    try {
      return await startSignIn(popup);
    } finally { update(session, { mutations: Math.max(0, session.snapshot.mutations - 1) }); }
  };
  const runCommand = async (request: (ctx: OnlineMutationContext) => Promise<OnlineCommandResult>, options?: { reportError?: boolean; worksOffline?: boolean }): Promise<OnlineCommandResult | undefined> => {
    const ctx = context();
    if (!ctx || session.snapshot.isCachedState || session.snapshot.transportError || (!options?.worksOffline && session.snapshot.state?.service !== "available") || session.snapshot.signOutPending || session.snapshot.accountHidden) return undefined;
    return mutate(() => request(ctx), options);
  };
  const cancelSignIn = async (): Promise<OnlineCommandResult | undefined> => {
    const current = session.snapshot.state;
    if (current?.connection.status === "signing_in") {
      const flowId = current.connection.flowId;
      return runCommand((ctx) => port.cancelSignIn({ ...ctx, flowId }));
    }
    return undefined;
  };
  const acceptConsent = async (): Promise<OnlineCommandResult | undefined> => {
    if (!session.snapshot.state || session.snapshot.isCachedState || session.snapshot.transportError || session.snapshot.state.service !== "available") return undefined;
    const current = session.snapshot.state;
    if (current.policy.status !== "available") { update(session, { commandError: { code: "policy_unavailable", retryable: true, retryAfter: null } }); return undefined; }
    const acceptedPolicyVersions = current.policy.versions;
    const ctx = context();
    if (ctx) return runCommand(() => port.acceptConsent({ ...ctx, acceptedPolicyVersions } satisfies ConsentInput));
    return undefined;
  };
  const setPreferences = (preferences: OnlinePreferenceChange) => runCommand((ctx) => port.setPreferences({ ...ctx, preferences }), { worksOffline: isOptOut(preferences) });
  const setDisplayName = (displayName: string | null) => runCommand((ctx) => port.setDisplayName({ ...ctx, displayName }), { reportError: false });
  const exportAccount = async (): Promise<ExportAccountResult | undefined> => {
    const ctx = context();
    if (!ctx || !canAuthenticate) return undefined;
    try { return await port.exportAccount(ctx); } catch { return undefined; }
  };
  const deleteAccount = () => runCommand((ctx) => port.deleteAccount(ctx), { reportError: false });
  const removeSharedLap = (remoteJobId: string) => runCommand((ctx) => host.removeSharedLap({ ...ctx, remoteJobId }), { reportError: false });
  const applyIncompleteSignOut = (response: OnlineCommandResult): void => {
    const current = session.snapshot.state;
    const acceptResponse = isOnlineStateRevisionCurrent(current, response.state);
    const changedEpoch = acceptResponse && response.state.accountEpoch !== current?.accountEpoch;
    if (host.cacheOnlineState && acceptResponse && response.state.connection.status === "signed_out") writeOnlineStateCache(response.state);
    update(session, { state: acceptResponse ? response.state : current, isCachedState: false, generation: changedEpoch ? session.snapshot.generation + 1 : session.snapshot.generation, signOutPending: false, accountHidden: true, commandError: response.ok ? { code: "internal_error", retryable: true, retryAfter: null } : response.error });
  };
  const signOut = async (): Promise<void> => {
    const ctx = context();
    if (!ctx) return;
    if (session.snapshot.signOutPending) return;
    const generation = session.snapshot.generation + 1;
    if (host.cacheOnlineState) clearOnlineStateCache();
    update(session, { generation, signOutPending: true, accountHidden: true, isCachedState: false, commandError: null, transportError: null });
    await qc.cancelQueries({ queryKey: ["raceiq-online"] });
    await qc.removeQueries({ queryKey: ["raceiq-online", "state"] });
    try {
      const response = await port.signOut(ctx);
      if (!isCurrentOnlineGeneration(generation, session.snapshot.generation)) return;
      if (response.ok && response.state.connection.status === "signed_out") {
        if (host.cacheOnlineState) writeOnlineStateCache(response.state);
        update(session, { state: response.state, isCachedState: false, signOutPending: false, accountHidden: false, commandError: null, transportError: null });
        qc.setQueryData(queryKeys.raceIqOnlineState(response.state.accountEpoch), response.state);
      } else applyIncompleteSignOut(response);
    } catch (error) { if (isCurrentOnlineGeneration(generation, session.snapshot.generation)) update(session, { signOutPending: false, accountHidden: true, isCachedState: false, transportError: transport(error) }); }
  };
  const state = snapshot.signOutPending || snapshot.accountHidden ? undefined : snapshot.state;
  const transportError = snapshot.transportError ?? (stateQuery.error instanceof OnlineTransportFailure ? stateQuery.error : null);
  const { canAuthenticate, canStopSharing, canMutate } = accountPermissions(state, snapshot, transportError);
  const isCurrentContext = () => session.snapshot.generation === snapshot.generation && session.snapshot.state?.accountEpoch === state?.accountEpoch && session.snapshot.state?.revision === state?.revision && !session.snapshot.accountHidden && !session.snapshot.signOutPending;
  return { state, isCachedState: snapshot.isCachedState, canAuthenticate, canMutate, canStopSharing, isCurrentContext, isPending: options.enabled !== false && stateQuery.isPending && !stateQuery.error && !snapshot.state && !snapshot.accountHidden, transportError, commandError: snapshot.commandError, isMutating: snapshot.mutations > 0, signOutPending: snapshot.signOutPending, accountHidden: snapshot.accountHidden, refresh, connect, cancelSignIn, acceptConsent, setPreferences, setDisplayName, exportAccount, deleteAccount, removeSharedLap, signOut };
}
