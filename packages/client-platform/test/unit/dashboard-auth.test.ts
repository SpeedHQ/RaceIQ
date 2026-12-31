import "@raceiq/test-dom";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { client } from "../../src/rpc/platform-client";
import { dashboardReturnPath, loadDashboardAuth, navigationAuth } from "../../src/rpc/dashboard-auth";
import type { AuthStatus } from "../../src/rpc/platform-routes";

const status = (isProtected: boolean): AuthStatus => ({
  pending: false, protected: isProtected, authenticated: true, method: null, csrf: null, upgrade: false, overrides: [], language: "en", onboardingComplete: true, setupDue: false,
  features: featureFlags(), network: null, interfaces: [], activeHosts: [], port: 3117, allowedOriginsOverride: null,
});

afterEach(() => { mock.restore(); });

test("an access answer that was on its way during a password change is asked again", async () => {
  const stale = Promise.withResolvers<Response>();
  let asked = 0;
  const answer = async (input: RequestInfo | URL) => {
    if (!String(input).endsWith("/api/auth/status")) return Response.json({ ok: true });
    asked++;
    return asked === 1 ? stale.promise : Response.json(status(true));
  };
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(answer, { preconnect: fetch.preconnect }));
  const loading = loadDashboardAuth();
  await client.api.auth.password.$put({ json: { password: "new password", currentPassword: "old password", exposureConfirmed: false } });
  stale.resolve(Response.json(status(false)));
  expect((await loading).protected).toBe(true);
  expect(asked).toBe(2);
});

test("login returns only to a page of this app", () => {
  expect(dashboardReturnPath("/fm23/sessions?day=1#lap")).toBe("/fm23/sessions?day=1#lap");
  for (const outside of ["//evil.example", "https://evil.example", "/\\evil.example", "/login?redirect=/fm23", "/onboarding", undefined]) expect(dashboardReturnPath(outside)).toBe("/");
});

test("once access is confirmed, opening a page does not wait for the server", async () => {
  let asked = 0;
  const answer = async () => {
    asked++;
    return Response.json(status(true));
  };
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(answer, { preconnect: fetch.preconnect }));
  await loadDashboardAuth();
  expect(navigationAuth()).toEqual(status(true));
  expect(asked).toBe(1);
});
