import type { AuthStatus } from "./platform-routes";
import { type AnyRouter, useRouteContext, useRouter } from "@tanstack/react-router";
import { client } from "./platform-client";
import { getSessionMutationGeneration, setCsrfToken } from "./client";
import { queryClient } from "../query/queryClient";
import { applyLocale } from "../format/locale";
import { getLocale, isLocale } from "@raceiq/client-platform/runtime";
import { setClientErrorReportingEnabled } from "./report-error";

export class DashboardAuthUnavailable extends Error {
  constructor(cause: unknown) { super("access_unavailable", { cause }); }
}
let localeInitialized = false;

// Covers a backend restart (dev hot reload, update) without surfacing an access error.
const TRANSIENT_RETRY_DELAYS_MS = [250, 500, 1000, 2000, 4000, 8000];

export async function requestAuthStatus() {
  for (let attempt = 0; ; attempt++) {
    const delay = TRANSIENT_RETRY_DELAYS_MS[attempt];
    try {
      const response = await client.api.auth.status.$get();
      if (response.status < 500 || delay === undefined) return response;
    } catch (error) {
      if (delay === undefined) throw error;
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, delay);
    await promise;
  }
}

let statusRequest: { generation: number; promise: Promise<AuthStatus> } | null = null;
let signedIn: { generation: number; status: AuthStatus } | null = null;
async function readDashboardAuth(): Promise<AuthStatus> {
  const generation = getSessionMutationGeneration();
  const response = await requestAuthStatus();
  if (generation !== getSessionMutationGeneration()) return loadDashboardAuth();
  if (!response.ok) throw new Error("access_unavailable");
  const status = await response.json();
  if (generation !== getSessionMutationGeneration()) return loadDashboardAuth();
  if (!status.authenticated) queryClient.clear();
  setCsrfToken(status.csrf);
  setClientErrorReportingEnabled(status.authenticated);
  if ((!localeInitialized || !status.pending) && isLocale(status.language) && getLocale() !== status.language) {
    applyLocale(status.language);
  }
  localeInitialized = true;
  signedIn = status.authenticated && !status.pending && status.onboardingComplete ? { generation, status } : null;
  return status;
}
export function loadDashboardAuth(): Promise<AuthStatus> {
  const generation = getSessionMutationGeneration();
  if (!statusRequest || statusRequest.generation !== generation) {
    const promise = readDashboardAuth().catch((error: unknown) => {
      if (generation !== getSessionMutationGeneration()) return loadDashboardAuth();
      signedIn = null;
      setClientErrorReportingEnabled(false);
      setCsrfToken(null);
      queryClient.clear();
      throw new DashboardAuthUnavailable(error);
    }).finally(() => {
      if (statusRequest?.promise === promise) statusRequest = null;
    });
    statusRequest = { generation, promise };
  }
  return statusRequest.promise;
}

/** Sign-in state for ordinary navigation, which must not wait on a busy backend once access is confirmed.
 *  `refreshDashboardAuth` runs every minute and on any 401, so revoked access still surfaces. */
export function navigationAuth(): AuthStatus | Promise<AuthStatus> {
  return signedIn?.generation === getSessionMutationGeneration() ? signedIn.status : loadDashboardAuth();
}

export async function refreshDashboardAuth(router: AnyRouter): Promise<void> {
  signedIn = null;
  await router.invalidate();
}

export function useDashboardAuth() {
  // Feature packages do not know the app's route types.
  const { auth: status }: { auth: AuthStatus } = useRouteContext({ from: "__root__" });
  const router = useRouter();
  return { status, refresh: () => refreshDashboardAuth(router) };
}

// Only allow an in-app destination, never a protocol-relative or external URL.
export function dashboardReturnPath(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  const url = new URL(value, window.location.origin);
  if (url.origin !== window.location.origin || ["/login", "/onboarding"].includes(url.pathname)) return "/";
  return `${url.pathname}${url.search}${url.hash}`;
}
