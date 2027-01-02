import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { act, answerRequests, controlLabels, fireEvent, renderWithQueries, screen, testQueryClient, waitFor } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { setTimeout as sleep } from "node:timers/promises";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { openCapture } from "@raceiq/voice-input";
import { DEFAULT_DISPLAY_SETTINGS, telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { EngineerVoiceControls } from "../../../ui/radio/EngineerVoiceControls";
import { EngineerVoiceProvider } from "../../../ui/radio/EngineerVoiceProvider";
import { useEngineerVoice } from "../../../ui/radio/useEngineerVoice";
import { MicrophoneSetting } from "../../../ui/settings/MicrophoneSetting";
import { type FakeMicrophone, installFakeMicrophone } from "../../support/fake-microphone";

Object.assign(globalThis, { __RACEIQ_DEV_WS_TARGET__: undefined });

let microphone: FakeMicrophone;
let settings: Record<string, unknown>;
let saveHold: Promise<void> | undefined;

beforeEach(() => {
  localStorage.clear();
  saveHold = undefined;
  microphone = installFakeMicrophone();
  settings = { ...DEFAULT_DISPLAY_SETTINGS, raceEngineerTalkKey: "F9", radioRaceEngineerEnabled: true };
  driving(false);
  answerRequests({
    "GET /api/voice-chat/models": { language: "en", model: "parakeet-110m", state: "installed", downloadBytes: 0 },
    "GET /api/overlays/host": { talkKeyRegistered: null },
    "GET /api/settings": () => settings,
    "PUT /api/settings": async ({ body }) => { await saveHold; settings = { ...settings, ...body }; return settings; },
  });
});

let restoreTimers = () => {};

afterEach(() => {
  restoreTimers();
  mock.restore();
  microphone.restore();
});

function Radio() {
  return <EngineerVoiceControls voice={useEngineerVoice()} />;
}

function open() {
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, settings);
  return renderWithQueries(<Radio />, queryClient);
}

const driving = (isGameRunning: boolean) => telemetryStore.setState((state) => ({ ...state, serverStatus: isGameRunning ? { detectedGame: { id: "ac-evo", name: "AC Evo" } } as never : null }));

type Page = ReturnType<typeof open>;

const button = (name: string) => screen.getByRole("button", { name });
const voiceSwitch = () => screen.getByRole("switch", { name: m.race_engineer_settings_voice_title() });
const pressed = (name: string) => button(name).getAttribute("aria-pressed");
const status = () => screen.getByRole("status").textContent;

async function choose({ user }: Page, name: string) {
  await user.click(button(name));
  await waitFor(() => expect(pressed(name)).toBe("true"));
}

async function start({ user }: Page) {
  const before = microphone.sockets.length;
  await user.click(voiceSwitch());
  await waitFor(() => expect(microphone.sockets).toHaveLength(before + 1));
  act(() => microphone.ready());
}

test("starting voice listens hands-free and sends what the driver says to the Race Engineer", async () => {
  const page = open();
  expect(pressed(m.ai_voice_mode_auto())).toBe("true");
  expect(voiceSwitch().getAttribute("aria-checked")).toBe("false");
  await start(page);
  expect(voiceSwitch().getAttribute("aria-checked")).toBe("true");
  expect(status()).toBe(m.ai_voice_state_listening());
  expect(microphone.sockets[0]!.sent[0]).toMatchObject({ mode: "auto", purpose: "race-engineer" });
  act(() => microphone.speak());
  expect(microphone.audioSent()).toBeGreaterThan(0);
});

test("the wake word mode is saved and names the phrase to say, and hands-free switches it off again", async () => {
  const page = open();
  await choose(page, m.race_engineer_voice_mode_wake());
  expect(settings).toMatchObject({ aiChatVoiceMode: "auto", raceEngineerWakeWord: true });
  await start(page);
  expect(status()).toBe(m.race_engineer_voice_wake_ready({ phrase: "Engineer" }));
  await choose(page, m.ai_voice_mode_auto());
  expect(settings).toMatchObject({ aiChatVoiceMode: "auto", raceEngineerWakeWord: false });
  expect(status()).toBe(m.ai_voice_state_listening());
});

test("with push to talk he listens only while the talk key is held, and letting go ends the question", async () => {
  const page = open();
  await choose(page, m.ai_voice_mode_ptt());
  await start(page);
  expect(status()).toBe(m.race_engineer_voice_ready());
  act(() => microphone.speak());
  expect(microphone.audioSent()).toBe(0);

  await waitFor(() => {
    fireEvent.keyDown(window, { key: "F9", code: "F9" });
    expect(status()).toBe(m.ai_voice_state_listening());
  });
  act(() => microphone.speak());
  expect(microphone.audioSent()).toBeGreaterThan(0);
  expect(microphone.sockets[0]!.sent).not.toContainEqual({ type: "end" });
  fireEvent.keyUp(window, { key: "F9", code: "F9" });
  expect(status()).toBe(m.race_engineer_voice_ready());
  expect(microphone.sockets[0]!.sent.at(-1)).toEqual({ type: "end" });
});

test("switching mode in the middle of a question drops that connection and listens again in the new mode", async () => {
  const page = open();
  await start(page);
  act(() => microphone.receive({ type: "partial", utterance: 1, text: "which gear" }));
  expect(screen.getByText("which gear")).toBeDefined();
  await choose(page, m.ai_voice_mode_ptt());
  await waitFor(() => expect(microphone.sockets).toHaveLength(2));
  act(() => microphone.ready());
  expect(microphone.sockets[0]!.readyState).toBe(3);
  expect(microphone.sockets[1]!.sent).toEqual([{ type: "start", mode: "push-to-talk", keyTerms: [], purpose: "race-engineer" }]);
  expect(screen.queryByText("which gear")).toBeNull();
  expect(status()).toBe(m.race_engineer_voice_ready());
});

test("the chosen mode is still there after a reload, and leaving the page releases the microphone", async () => {
  const first = open();
  await choose(first, m.ai_voice_mode_ptt());
  first.unmount();

  const page = open();
  expect(pressed(m.ai_voice_mode_ptt())).toBe("true");
  await start(page);
  expect(microphone.tracks.map(({ stopped }) => stopped)).toEqual([false]);
  page.unmount();
  expect(microphone.tracks.map(({ stopped }) => stopped)).toEqual([true]);
  expect(microphone.sockets[0]!.readyState).toBe(3);
});

test("voice he started listens again when he comes back to a running game, and stays off once he stops it", async () => {
  settings = { ...settings, raceEngineerTalkKey: "" };
  const first = open();
  await start(first);
  await waitFor(() => expect(settings).toMatchObject({ raceEngineerVoice: "on" }));
  act(() => driving(true));
  first.unmount();
  localStorage.clear();

  const second = open();
  await waitFor(() => expect(microphone.sockets).toHaveLength(2));
  act(() => microphone.ready());
  expect(status()).toBe(m.ai_voice_state_listening());
  const save = Promise.withResolvers<void>();
  saveHold = save.promise;
  await second.user.click(voiceSwitch());
  await act(() => sleep(50));
  expect(settings).toMatchObject({ raceEngineerVoice: "on" });
  expect(microphone.sockets).toHaveLength(2);
  expect(microphone.tracks.map(({ stopped }) => stopped)).toEqual([true, true]);
  save.resolve();
  await waitFor(() => expect(settings).toMatchObject({ raceEngineerVoice: "off" }));
  second.unmount();
  localStorage.clear();

  settings = { ...settings, raceEngineerTalkKey: "F9" };
  open();
  await act(() => sleep(50));
  expect(microphone.sockets).toHaveLength(2);
});

test("voice listens again after the connection to RaceIQ drops", async () => {
  const page = open();
  await start(page);
  act(() => microphone.sockets[0]!.close());
  await waitFor(() => expect(microphone.sockets).toHaveLength(2), { timeout: 4_000 });
  act(() => microphone.ready());
  expect(status()).toBe(m.ai_voice_state_listening());
});

test("the Race Engineer listens again once AI Chat gives the microphone back", async () => {
  driving(true);
  open();
  await waitFor(() => expect(microphone.sockets).toHaveLength(1));
  act(() => microphone.ready());
  const chat = await act(() => openCapture({ workletUrl: "", signal: new AbortController().signal, onFrame() {}, onEnded() {}, onTaken() {} }));
  expect(microphone.sockets[0]!.readyState).toBe(3);
  await act(() => sleep(50));
  expect(microphone.sockets).toHaveLength(1);

  act(() => chat.close());
  await waitFor(() => expect(microphone.sockets).toHaveLength(2));
  act(() => microphone.ready());
  expect(status()).toBe(m.ai_voice_state_listening());
});

test("a window without the recognition session stays quiet and tries again until it gets it", async () => {
  const realSetTimeout = globalThis.setTimeout;
  const retries: (() => void)[] = [];
  // A Bun spy would make Testing Library expect fake timers.
  globalThis.setTimeout = Object.assign((run: () => void, delayMs?: number) => {
    if (delayMs === 10_000) retries.push(run);
    return realSetTimeout(run, delayMs);
  }, realSetTimeout) as typeof setTimeout;
  restoreTimers = () => { globalThis.setTimeout = realSetTimeout; };
  driving(true);
  open();
  await waitFor(() => expect(microphone.sockets).toHaveLength(1));
  for (const attempt of [1, 2]) {
    act(() => microphone.receive({ type: "error", code: "busy" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(retries).toHaveLength(attempt);
    act(() => retries.at(-1)!());
    expect(status()).toBe("");
    await waitFor(() => expect(microphone.sockets).toHaveLength(attempt + 1));
  }
  act(() => microphone.ready());
  expect(status()).toBe(m.ai_voice_state_listening());
});

test("a talk key is enough for voice to start with the game and to stop after it", async () => {
  open();
  await act(() => sleep(50));
  expect(microphone.sockets).toHaveLength(0);
  act(() => driving(true));
  await waitFor(() => expect(microphone.sockets).toHaveLength(1));
  act(() => microphone.ready());
  expect(status()).toBe(m.ai_voice_state_listening());
  act(() => driving(false));
  expect(microphone.tracks.map(({ stopped }) => stopped)).toEqual([true]);
});

test("the microphone test shows the recognised words, asks nothing and opens the chosen microphone", async () => {
  localStorage.setItem("raceiq-microphone", "usb");
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, settings);
  const page = renderWithQueries(<ControlLabelsProvider labels={controlLabels}><EngineerVoiceProvider><MicrophoneSetting /></EngineerVoiceProvider></ControlLabelsProvider>, queryClient);
  const getUserMedia = spyOn(navigator.mediaDevices, "getUserMedia");
  await page.user.click(button(m.race_engineer_mic_test()));
  await waitFor(() => expect(microphone.sockets).toHaveLength(1));
  expect(getUserMedia.mock.calls[0]![0]).toMatchObject({ audio: { deviceId: { exact: "usb" } } });
  act(() => microphone.ready());
  expect(microphone.sockets[0]!.sent[0]).not.toHaveProperty("purpose");
  act(() => microphone.receive({ type: "final", utterance: 1, text: "can you hear me" }));
  expect(screen.getByText("can you hear me")).toBeDefined();
  await page.user.click(button(m.race_engineer_mic_test_stop()));
  expect(microphone.tracks.map(({ stopped }) => stopped)).toEqual([true]);
});
