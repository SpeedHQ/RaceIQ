import { act, answerRequests, render, screen, waitFor } from "@raceiq/test-dom";
import { queryClient } from "@raceiq/client-platform/query/queryClient";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { uiStore } from "@raceiq/client-platform/stores/ui";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { routeTree } from "../../src/routeTree.gen";
import { authStatus } from "../support/app-page";

Object.assign(globalThis, { __RACEIQ_DEV_WS_TARGET__: undefined });
const nativeSocket = globalThis.WebSocket;
const sockets: SilentSocket[] = [];

class SilentSocket {
  static readonly OPEN = 1;
  readyState = 0;
  readonly url: string;
  constructor(url: string | URL) { this.url = String(url); sockets.push(this); }
  addEventListener() {}
  removeEventListener() {}
  send() {}
  close() { this.readyState = 3; }
}

class SilentAudio {
  readonly state = "suspended";
  onstatechange = null;
  resume = async () => {};
  close = async () => {};
}

beforeEach(() => {
  sockets.length = 0;
  Object.assign(globalThis, { WebSocket: SilentSocket, AudioContext: SilentAudio });
});
afterEach(() => {
  globalThis.WebSocket = nativeSocket;
  uiStore.actions.closeSettings();
  queryClient.clear();
  mock.restore();
});

const page = () => document.querySelector("main")?.textContent ?? document.body.textContent ?? "";

async function openApp(address: string, settings: object = {}, routes: Parameters<typeof answerRequests>[0] = {}) {
  answerRequests({ "GET /api/auth/status": () => authStatus(), "GET /api/settings": () => ({ ...DEFAULT_DISPLAY_SETTINGS, onboardingComplete: true, ...settings }), ...routes });
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [address] }) });
  await router.load();
  render(<RouterProvider router={router as never} />);
  await waitFor(() => expect(queryClient.getQueryData(["settings"])).toBeDefined());
  return { router };
}

test.each([
  ["/", "Latest activity"],
  ["/live", "Waiting for telemetry"],
  ["/live/pit", "Waiting for telemetry"],
  ["/dev", "Dev State"],
  ["/overlay", "disconnected"],
  ["/overlays/dashboards", "Hostname override"],
  ["/overlays/streaming", "Set up in OBS"],
  ["/overlays/game", "Game overlay"],
  ["/overlays/combo-1", "Waiting for lap data…"],
  ["/overlays/combo-2", "Waiting for track…"],
])("%s renders inside the app", async (address, text) => {
  await openApp(address);
  await waitFor(() => expect(page()).toContain(text));
  expect(page()).not.toContain("Something went wrong");
});

test("changing callouts, opening settings and changing page keep the one radio connection", async () => {
  const { router } = await openApp("/live");
  const radio = () => sockets.filter(({ url }) => url.includes("/api/live-engineer/audio"));
  await waitFor(() => expect(radio()).toHaveLength(1));
  const change = (settings: object) => act(async () => { queryClient.setQueryData(["settings"], { ...DEFAULT_DISPLAY_SETTINGS, onboardingComplete: true, ...settings }); });
  await change({ radioSpotterEnabled: false, radioRaceEngineerEnabled: false });
  await change({ radioSpotterEnabled: true, radioRaceEngineerEnabled: true });
  await act(async () => uiStore.actions.openSettings("sound"));
  await waitFor(() => expect(screen.getByRole("button", { name: "Close settings" })).toBeDefined());
  await act(async () => uiStore.actions.closeSettings());
  await act(async () => { await router.navigate({ to: "/overlays/streaming" }); });
  await waitFor(() => expect(page()).toContain("Set up in OBS"));
  expect(radio()).toHaveLength(1);
  expect(radio()[0]!.readyState).toBe(0);
});


test.each([
  [false, null, false],
  [false, "1.0.0", true],
  [true, null, true],
] as const)("voice pack update prompt with automatic callouts %s and installed version %s", async (callouts, installedVersion, prompt) => {
  const status = { installedVersion, latestVersion: "2.0.0", updateAvailable: true, installing: false };
  await openApp("/live", { radioSpotterEnabled: callouts, radioRaceEngineerEnabled: callouts, radioQuestionAudioEnabled: true, chatProvider: "gemini" }, {
    "GET /api/live-engineer/voice-pack": status,
  });
  await waitFor(() => expect(queryClient.getQueryData(["live-engineer-voice-pack", "en"])).toEqual(status));
  expect(document.body.textContent?.includes("Race Engineer voice package update available (2.0.0).")).toBe(prompt);
});
