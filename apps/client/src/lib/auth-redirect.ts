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
  const welcome = new URLSearchParams(location.searchStr).has("welcome") || undefined;
  if (!onAuthPage && (auth.setupDue || welcome)) {
    throw redirect({ to: "/onboarding", search: { redirect: href, welcome } });
  }
}
