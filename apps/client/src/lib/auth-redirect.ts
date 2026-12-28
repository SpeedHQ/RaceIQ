import type { AuthStatus } from "@raceiq/client-platform/rpc/platform-routes";
import { redirect } from "@tanstack/react-router";

/** Throws the redirect to the access page this visitor must finish first. */
export function redirectForAuth(
  auth: AuthStatus,
  location: { pathname: string; href: string; searchStr: string },
): void {
  const { pathname, href } = location;
  if (auth.pending) {
    if (pathname !== "/onboarding") throw redirect({ to: "/onboarding", search: { redirect: href, welcome: undefined } });
    return;
  }
  if (!auth.authenticated) {
    if (pathname !== "/login") throw redirect({ to: "/login", search: { redirect: href } });
    return;
  }
  const onAuthPage = pathname === "/login" || pathname === "/onboarding";
  if (!onAuthPage && (!auth.onboardingComplete || new URLSearchParams(location.searchStr).has("welcome"))) {
    throw redirect({ to: "/onboarding", search: { redirect: href, welcome: true } });
  }
}
