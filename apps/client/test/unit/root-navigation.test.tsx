import { act, render, screen } from "@raceiq/test-dom";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, isRedirect, Outlet, RouterProvider } from "@tanstack/react-router";
import { expect, test } from "bun:test";
import { redirectForAuth } from "../../src/lib/auth-redirect";
import { useRenderedPathname } from "../../src/lib/rendered-pathname";
import { authStatus } from "@raceiq/client-platform/test-support/auth-status";

type Status = Parameters<typeof authStatus>[0];

function redirectOf(auth: Status, href: string): unknown {
  const { pathname, search } = new URL(href, "http://localhost");
  try {
    redirectForAuth(authStatus(auth), { pathname, href, searchStr: search });
  } catch (thrown) {
    if (!isRedirect(thrown)) throw thrown;
    return { to: thrown.options.to, search: thrown.options.search };
  }
  return null;
}

test("the shell keeps the shown page's address until the next page is ready", async () => {
  let gate: Promise<void> = Promise.resolve();
  const root = createRootRoute({ beforeLoad: () => gate, component: () => <><output>{useRenderedPathname()}</output><Outlet /></> });
  const anywhere = createRoute({ getParentRoute: () => root, path: "$" });
  const router = createRouter({ routeTree: root.addChildren([anywhere]), history: createMemoryHistory({ initialEntries: ["/f125/driver"] }) });
  await router.load();
  render(<RouterProvider router={router as never} />);
  const shown = () => screen.getByRole("status").textContent;
  expect(shown()).toBe("/f125/driver");

  const held = Promise.withResolvers<void>();
  gate = held.promise;
  let leaving = Promise.resolve();
  await act(async () => { leaving = router.navigate({ to: "/" as never }); await Promise.resolve(); });
  expect(router.state.location.pathname).toBe("/");
  expect(shown()).toBe("/f125/driver");
  await act(async () => { held.resolve(); await leaving; });
  expect(shown()).toBe("/");
});

test("a visitor finishes setup, then login, then the welcome before a page opens", () => {
  expect(redirectOf({ pending: true, authenticated: false }, "/fm23/sessions?day=1")).toEqual({ to: "/onboarding", search: { redirect: "/fm23/sessions?day=1", welcome: undefined } });
  expect(redirectOf({ authenticated: false, protected: true }, "/fm23/sessions")).toEqual({ to: "/login", search: { redirect: "/fm23/sessions" } });
  expect(redirectOf({ onboardingComplete: false }, "/fm23")).toEqual({ to: "/onboarding", search: { redirect: "/fm23", welcome: true } });
  expect(redirectOf({}, "/fm23?welcome")).toEqual({ to: "/onboarding", search: { redirect: "/fm23?welcome", welcome: true } });
  expect(redirectOf({}, "/fm23")).toBeNull();
});

test("the access pages themselves never redirect", () => {
  expect(redirectOf({ pending: true, authenticated: false }, "/onboarding")).toBeNull();
  expect(redirectOf({ authenticated: false }, "/login")).toBeNull();
  expect(redirectOf({ onboardingComplete: false }, "/onboarding?welcome")).toBeNull();
});
