import { act, renderWithQueries, screen, testQueryClient } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { gameStore } from "@raceiq/client-platform/stores/game";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import type { ComponentProps } from "react";
import { AskEngineerPanel } from "../../../ui/radio/AskEngineerPanel";
import { useLiveEngineerStore } from "../../../ui/store";

type Voice = ComponentProps<typeof AskEngineerPanel>["voice"];

const silentMic = { phase: "off", mode: "auto", talking: false, partial: "", error: null } as unknown as Voice["snapshot"];
const speechModel = (patch: object = {}) => ({ failed: false, installing: false, install: mock(), check: mock(), ...patch }) as unknown as Voice["setup"]["model"];
const voice = (setup: Voice["setup"]) => ({ mic: {}, snapshot: silentMic, setup, start: mock(), begin: mock(), stop: mock() }) as unknown as Voice;

let requests: string[];

beforeEach(() => {
  requests = [];
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(`${init?.method} ${String(input)} ${init?.body ?? ""}`.trim());
    return Response.json({ ok: true });
  }, { preconnect: fetch.preconnect }));
});

afterEach(() => {
  mock.restore();
  gameStore.actions.setGameId(null);
  useLiveEngineerStore.setState({ conversation: null });
});

function open(setup: Voice["setup"] = { open: false, model: speechModel() }) {
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);
  const onOpenSettings = mock();
  const panelVoice = voice(setup);
  return { onOpenSettings, voice: panelVoice, ...renderWithQueries(<AskEngineerPanel voice={panelVoice} onOpenSettings={onOpenSettings} />, queryClient) };
}

const question = () => screen.getByLabelText<HTMLInputElement>(m.race_engineer_ask_label());
const ask = () => screen.getByRole("button", { name: m.race_engineer_ask_send() });

test("without a live session the question stays in the box and is not sent", async () => {
  const { user } = open();
  await user.type(question(), "How far ahead?");
  await user.click(ask());
  expect((await screen.findByRole("alert")).textContent).toBe(m.race_engineer_ask_error_no_session());
  expect(question().value).toBe("How far ahead?");
  expect(requests).toEqual([]);
});

test("an accepted question leaves the box, and one typed while it was sent stays", async () => {
  gameStore.actions.setGameId("f1-2025");
  const { user } = open();
  await user.type(question(), "First");
  await user.click(ask());
  expect(requests).toEqual(['POST /api/race-engineer/ask {"text":"First"}']);
  expect(question().value).toBe("");

  const slow = Promise.withResolvers<Response>();
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(() => slow.promise, { preconnect: fetch.preconnect }));
  await user.type(question(), "Second");
  await user.click(ask());
  await user.clear(question());
  await user.type(question(), "Third");
  await act(async () => slow.resolve(Response.json({ ok: true })));
  expect(question().value).toBe("Third");
});

test("a missing provider leads to the Race Engineer settings", async () => {
  const { user, onOpenSettings } = open();
  act(() => useLiveEngineerStore.setState({
    conversation: { type: "race-engineer-conversation", questionId: "q", phase: "failed", question: "Who is ahead?", answer: "", error: "missing-provider", modelSlow: false },
  }));
  expect(screen.getByRole("alert").textContent).toContain(m.race_engineer_ask_error_provider_missing());
  await user.click(screen.getByRole("button", { name: m.race_engineer_ask_open_settings() }));
  expect(onOpenSettings).toHaveBeenCalledTimes(1);
});

test("talking without the speech model offers to install it, and can be left again", async () => {
  const model = speechModel({ status: { state: "missing", modelId: "speech", totalBytes: 1 } });
  const { user, voice: opened } = open({ open: true, model });
  expect(screen.getByText(new RegExp(m.ai_voice_model_missing()))).toBeDefined();
  await user.click(screen.getByRole("button", { name: m.ai_voice_install() }));
  expect(model.install).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: m.common_cancel() }));
  expect(opened.stop).toHaveBeenCalledTimes(1);
  expect(question().disabled).toBe(false);
});
