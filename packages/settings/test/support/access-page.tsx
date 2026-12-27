import { renderSettings } from "./settings-page";
import type { AuthStatus } from "@raceiq/client-platform/rpc/platform-routes";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { spyOn } from "bun:test";
import type { ComponentType } from "react";

function authStatus(overrides: Partial<AuthStatus> = {}): AuthStatus {
  return {
    pending: false, protected: false, authenticated: true, csrf: null, upgrade: false, overrides: [], language: "en", onboardingComplete: true,
    features: featureFlags(), network: null, interfaces: [], activeHosts: ["127.0.0.1"], port: 3117, allowedOriginsOverride: null, ...overrides,
  };
}

/** Renders a page that reads the access status; `auth` is asked again whenever the page refreshes it. */
export async function renderAccessPage(Page: ComponentType, auth: () => Partial<AuthStatus> = () => ({}), settings: Record<string, unknown> = {}) {
  const root = createRootRoute({ beforeLoad: () => ({ auth: authStatus(auth()) }), component: Page });
  const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: ["/"] }) });
  await router.load();
  return renderSettings(<RouterProvider router={router as never} />, settings);
}

/** Keeps every answer for `path` waiting until the returned function is called. Use after `answerRequests`. */
export function holdAnswers(path: string): () => void {
  const requests = spyOn(globalThis, "fetch");
  const answer = requests.getMockImplementation()!;
  const held = Promise.withResolvers<void>();
  const wait = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith(path)) await held.promise;
    return answer(input, init);
  };
  requests.mockImplementation(Object.assign(wait, { preconnect: fetch.preconnect }));
  return held.resolve;
}

/** Replaces the browser's two ways to copy; returns what the page put on the clipboard and a function that restores the browser. */
export function replaceClipboard({ writeText, copyCommand = false }: { writeText?: (text: string) => Promise<void>; copyCommand?: boolean }) {
  const copied: string[] = [];
  const clipboard = writeText && { writeText: async (text: string) => { await writeText(text); copied.push(text); } };
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
  document.execCommand = () => {
    if (copyCommand && document.activeElement instanceof HTMLTextAreaElement) copied.push(document.activeElement.value);
    return copyCommand;
  };
  return copied;
}
