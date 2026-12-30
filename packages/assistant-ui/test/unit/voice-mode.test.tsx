import { act, answerRequests, fireEvent, renderWithQueries, screen, testQueryClient, waitFor } from "@raceiq/test-dom";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { type ControlLabels, ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { useLiveEngineerStore } from "@raceiq/live-engineer/ui";
import type { VoiceChatModelStatus } from "@raceiq/shared/platform/voice-chat/protocol";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from "@tanstack/react-router";
import type { UIMessage } from "ai";
import { ChatPanel } from "../../ui/ai-chat/ChatPanel";
import { installVoiceDevices, speechWav, type VoiceDevices } from "../support/voice-devices";

const CHAT = "POST /api/laps/7/chat";
const CANCEL_RUN = "POST /api/chats/tune-session-42/run/cancel";
const SPEECH = "POST /api/live-engineer/tts/stream";
const INSTALLED: VoiceChatModelStatus = { language: "en", model: "parakeet-110m", state: "installed", downloadBytes: 0 };
const MISSING: VoiceChatModelStatus = { language: "fr", model: "parakeet-0.6b-v3", state: "missing", downloadBytes: 482 * 1024 * 1024 };
const FINISHED = [{ id: "saved", role: "assistant", parts: [{ type: "text", text: "Brake later. Then get on the throttle." }] }] as UIMessage[];

Object.assign(globalThis, { __RACEIQ_DEV_WS_TARGET__: undefined });

const controlLabels = new Proxy({}, { get: (_labels, name) => () => String(name) }) as ControlLabels;

let devices: VoiceDevices;
let calls: ReturnType<typeof answerRequests>;
let model: { status: VoiceChatModelStatus; afterInstall: VoiceChatModelStatus };
let settings: Record<string, unknown>;
let speech: () => Response;
let replies: ReturnType<typeof streamedReply>[];

/** A chat answer the test writes piece by piece. */
function streamedReply() {
  const pipe = new TransformStream<Uint8Array, Uint8Array>();
  const writer = pipe.writable.getWriter();
  const send = (part: object) => writer.write(new TextEncoder().encode(`data: ${JSON.stringify(part)}\n\n`)).catch(() => {});
  void send({ type: "text-start", id: "t" });
  return {
    response: new Response(pipe.readable, { headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" } }),
    write: (delta: string) => { void send({ type: "text-delta", id: "t", delta }); },
    finish() {
      void send({ type: "text-end", id: "t" });
      void send({ type: "finish" });
      void writer.close().catch(() => {});
    },
  };
}

beforeEach(() => {
  devices = installVoiceDevices();
  model = { status: INSTALLED, afterInstall: INSTALLED };
  settings = { ...DEFAULT_DISPLAY_SETTINGS, chatProvider: "openai-compatible", chatModel: "local-model", localEndpoint: "http://localhost:1234" };
  speech = () => new Response(speechWav());
  replies = [];
  calls = answerRequests({
    "GET /api/voice-chat/models": () => model.status,
    "POST /api/voice-chat/models/install": () => model.afterInstall,
    "GET /api/settings": () => settings,
    "PUT /api/settings": ({ body }) => { settings = { ...settings, ...body }; return settings; },
    "GET /api/chats/tune-session-42/generations": { activeThreadId: "tune-session-42", generations: [{ threadId: "tune-session-42", generation: 1, active: true }] },
    "GET /api/chats/tune-session-42/run": { status: "none" },
    [CANCEL_RUN]: { cancelled: true },
    [SPEECH]: () => speech(),
    [CHAT]: () => {
      const reply = streamedReply();
      replies.push(reply);
      return reply.response;
    },
  });
});

afterEach(() => {
  mock.restore();
  devices.restore();
  useLiveEngineerStore.setState({ speaking: false });
});

async function open(history: UIMessage[] = [], compactThreadId?: string) {
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, settings);
  const root = createRootRoute({ component: Outlet });
  const lap = createRoute({ getParentRoute: () => root, path: "/", component: () => <ChatPanel kind="lap" compactThreadId={compactThreadId} api="/api/laps/7/chat" historyQueryKey={["chat", 7]} fetchHistory={async () => history} /> });
  const sessions = createRoute({ getParentRoute: () => root, path: "/sessions", component: () => <p>Sessions page</p> });
  const router = createRouter({ routeTree: root.addChildren([lap, sessions]), history: createMemoryHistory({ initialEntries: ["/"] }) });
  await router.load();
  const page = renderWithQueries(<ControlLabelsProvider labels={controlLabels}><RouterProvider router={router as never} /></ControlLabelsProvider>, queryClient);
  await screen.findByRole("textbox", { name: m.ai_chat_message_input() });
  return { ...page, router };
}

type Page = Awaited<ReturnType<typeof open>>;

const button = (name: string) => screen.getByRole("button", { name });
const status = () => screen.queryByRole("status")?.textContent;
const sent = (path: string) => calls.filter((call) => `${call.method} ${call.path}` === path);
const spoken = () => sent(SPEECH).map(({ body }) => body.text as string);

async function startVoice({ user }: Page) {
  const before = devices.sockets.length;
  await user.click(button(m.ai_voice_start()));
  await waitFor(() => expect(devices.sockets).toHaveLength(before + 1));
  act(() => devices.ready());
  expect(status()).toBe(m.ai_voice_state_listening());
}

async function ask(text: string, utterance = 1) {
  const before = replies.length;
  act(() => {
    devices.receive({ type: "speech-start", utterance });
    devices.receive({ type: "final", utterance, text });
  });
  await waitFor(() => expect(replies).toHaveLength(before + 1));
  return replies.at(-1)!;
}

async function typedChatWorks({ user }: Page) {
  const before = replies.length;
  await user.type(screen.getByRole("textbox", { name: m.ai_chat_message_input() }), "Typed question");
  await user.click(button(m.ai_chat_send_message()));
  await waitFor(() => expect(replies).toHaveLength(before + 1));
  replies.at(-1)!.write("A typed answer.");
  replies.at(-1)!.finish();
  expect(await screen.findByText("A typed answer.")).toBeDefined();
}

async function hearing(page: Page) {
  await startVoice(page);
  const reply = await ask("Where do I lose time?");
  reply.write("Brake later. Turn in earlier. Then get on the throttle. ");
  await waitFor(() => expect(devices.playing()).toBe(2));
  await waitFor(() => expect(status()).toBe(m.ai_voice_state_speaking()));
  return reply;
}

test("a spoken question is one chat message, and only its prose is heard, starting before the answer is complete", async () => {
  const page = await open();
  await startVoice(page);
  expect(sent(CHAT)).toEqual([]);
  const reply = await ask("Where do I lose time?");
  reply.write("Brake later. ");
  await waitFor(() => expect(devices.playing()).toBe(1));
  expect(sent(CHAT)).toHaveLength(1);
  expect(sent(CHAT)[0]!.body).toMatchObject({ voice: true, messages: [{ role: "user", parts: [{ type: "text", text: "Where do I lose time?" }] }] });

  const long = `This sentence ${"keeps going on about braking points and throttle traces, ".repeat(12)}until it ends.`;
  reply.write(`\n\n| Sector | Delta |\n| --- | --- |\n| TABLECELL | 0.2 |\n\n\`\`\`ts\nconst CODEBLOCK = 1;\n\`\`\`\n\n${long} That is all.`);
  reply.finish();
  await waitFor(() => {
    act(() => devices.playOut());
    expect(spoken().at(-1)).toBe("That is all.");
  });
  expect(spoken()[0]).toBe("Brake later.");
  expect(spoken().slice(1, -1).join(" ")).toBe(long);
  expect(Math.max(...spoken().map((text) => text.length))).toBeLessThanOrEqual(500);
  await waitFor(() => {
    act(() => devices.playOut());
    expect(status()).toBe(m.ai_voice_state_listening());
  });
});

test("a spoken turn contacts only the RaceIQ server", async () => {
  const hosts: string[] = [];
  const answer = globalThis.fetch;
  globalThis.fetch = Object.assign((input: RequestInfo | URL, init?: RequestInit) => {
    hosts.push(new URL(input instanceof Request ? input.url : String(input), window.location.href).host);
    return answer(input, init);
  }, { preconnect: answer.preconnect });
  try {
    await hearing(await open());
  } finally {
    globalThis.fetch = answer;
  }
  expect(hosts.length).toBeGreaterThan(3);
  expect(new Set(hosts)).toEqual(new Set([window.location.host]));
  expect(devices.sockets.map(({ url }) => url)).toEqual([`ws://${window.location.host}/api/voice-chat/listen`]);
});

test("with voice off a typed question is ordinary chat: no microphone, no speech, no spoken style", async () => {
  await typedChatWorks(await open());
  expect(sent(CHAT)).toHaveLength(1);
  expect(sent(CHAT)[0]!.body).not.toHaveProperty("voice");
  expect(spoken()).toEqual([]);
  expect(devices.tracks).toEqual([]);
  expect(devices.sockets).toEqual([]);
});

describe("voice that cannot start leaves typing usable", () => {
  test("a denied microphone", async () => {
    devices.settings.microphoneFailure = new DOMException("no", "NotAllowedError");
    const page = await open();
    await page.user.click(button(m.ai_voice_start()));
    expect((await screen.findByRole("alert")).textContent).toBe(m.ai_voice_error_denied());
    await typedChatWorks(page);
  });

  test("a page the browser does not trust with the microphone", async () => {
    Object.defineProperty(window, "isSecureContext", { value: false, configurable: true, writable: true });
    const page = await open();
    await page.user.click(button(m.ai_voice_start()));
    expect((await screen.findByRole("alert")).textContent).toBe(m.ai_voice_error_insecure());
    expect(screen.queryByRole("button", { name: m.ai_voice_begin() })).toBeNull();
    expect(sent("GET /api/voice-chat/models")).toEqual([]);
    await typedChatWorks(page);
  });

  test("a speech model that is not installed and cannot be downloaded", async () => {
    model = { status: MISSING, afterInstall: { ...MISSING, error: "connection refused" } };
    const page = await open();
    await page.user.click(button(m.ai_voice_start()));
    expect((await screen.findByText(m.ai_voice_model_missing())).parentElement!.textContent).toContain("482");
    expect(screen.queryByRole("button", { name: m.ai_voice_begin() })).toBeNull();
    await page.user.click(button(m.ai_voice_install()));
    expect((await screen.findByRole("alert")).textContent).toBe(m.ai_voice_install_failed({ reason: "connection refused" }));
    expect(button(m.ai_voice_install_retry())).toBeDefined();
    expect(devices.tracks).toEqual([]);
    await typedChatWorks(page);
  });
});

test("installing the speech model shows its stage and how far it is", async () => {
  model = { status: MISSING, afterInstall: { ...MISSING, state: "installing", downloadBytes: 0, progress: { stage: "unpacking", percent: 72 } } };
  const page = await open();
  await page.user.click(button(m.ai_voice_start()));
  await page.user.click(await screen.findByRole("button", { name: m.ai_voice_install() }));
  expect((await screen.findByRole("progressbar")).getAttribute("aria-valuenow")).toBe("72");
  expect(screen.getByText(m.ai_voice_model_unpacking())).toBeDefined();
});

test("without the speech engine the answer stays on screen, the reason is shown and voice keeps listening", async () => {
  speech = () => Response.json({ reason: "executable-missing" }, { status: 503 });
  const page = await open();
  await startVoice(page);
  const reply = await ask("Where do I lose time?");
  reply.write("Brake later into turn one.");
  reply.finish();
  expect((await screen.findByRole("alert")).textContent).toBe(m.ai_voice_error_tts_missing());
  expect(await screen.findByText("Brake later into turn one.")).toBeDefined();
  await waitFor(() => expect(status()).toBe(m.ai_voice_state_listening()));
});

describe("leaving voice chat during a spoken answer releases the microphone and stops the sound", () => {
  const leaving: [string, (page: Page) => Promise<unknown>][] = [
    ["closing voice mode", async ({ user }) => {
      await user.click(button(m.ai_voice_stop()));
      expect(screen.queryByRole("group", { name: m.ai_voice_title() })).toBeNull();
    }],
    ["opening another page", async ({ router }) => {
      await act(() => router.navigate({ to: "/sessions" as never }));
      expect(await screen.findByText("Sessions page")).toBeDefined();
    }],
    ["the microphone being unplugged", async () => {
      act(() => devices.tracks[0]!.onended?.());
      expect((await screen.findByRole("alert")).textContent).toBe(m.ai_voice_error_mic_lost());
    }],
  ];
  for (const [title, leave] of leaving) {
    test(title, async () => {
      const page = await open();
      const reply = await hearing(page);
      await leave(page);
      expect(devices.tracks.map(({ stopped }) => stopped)).toEqual([true]);
      expect(devices.sockets[0]!.closed).toBe(true);
      expect(devices.playing()).toBe(0);
      const before = spoken().length;
      reply.write("One more sentence. ");
      reply.finish();
      await act(async () => { await reply.response.body?.cancel().catch(() => {}); });
      expect(spoken()).toHaveLength(before);
      expect(devices.playing()).toBe(0);
    });
  }
});

test("a radio callout silences the answer, which goes on with the sentence that was cut", async () => {
  await hearing(await open());
  act(() => devices.playOut());
  await waitFor(() => expect(devices.playing()).toBe(1));
  expect(spoken()).toEqual(["Brake later.", "Turn in earlier.", "Then get on the throttle."]);

  act(() => useLiveEngineerStore.setState({ speaking: true }));
  expect(devices.playing()).toBe(0);
  expect(spoken()).toHaveLength(3);
  act(() => useLiveEngineerStore.setState({ speaking: false }));
  await waitFor(() => expect(devices.playing()).toBe(1));
  expect(spoken().slice(3)).toEqual(["Then get on the throttle."]);
});

test("a finished reply plays on request, stops on request and plays again from the start, all without the microphone", async () => {
  const { user } = await open(FINISHED);
  await user.click(await screen.findByRole("button", { name: m.ai_chat_play_reply() }));
  await waitFor(() => expect(devices.playing()).toBe(2));
  await user.click(button(m.ai_chat_stop_reply()));
  expect(devices.playing()).toBe(0);

  await user.click(button(m.ai_chat_play_reply()));
  await waitFor(() => expect(devices.playing()).toBe(2));
  expect(spoken().slice(2)).toEqual(["Brake later.", "Then get on the throttle."]);
  act(() => devices.playOut());
  expect(await screen.findByRole("button", { name: m.ai_chat_play_reply() })).toBeDefined();
  expect(devices.tracks).toEqual([]);
  expect(sent(CHAT)).toEqual([]);
});

test("voice starts hands-free, then in the mode used last, also after a reload", async () => {
  const pressed = (name: string) => button(name).getAttribute("aria-pressed");
  let page = await open();
  await startVoice(page);
  expect(pressed(m.ai_voice_mode_auto())).toBe("true");
  for (const [name, saved] of [[m.ai_voice_mode_ptt(), "push-to-talk"], [m.ai_voice_mode_auto(), "auto"]] as const) {
    await page.user.click(button(name));
    await waitFor(() => expect(settings.aiChatVoiceMode).toBe(saved));
    await page.user.click(button(m.ai_voice_stop()));
    await startVoice(page);
    expect(pressed(name)).toBe("true");
    page.unmount();
    page = await open();
    await startVoice(page);
    expect(pressed(name)).toBe("true");
    expect(devices.sockets.at(-1)!.sent[0]).toMatchObject({ type: "start", mode: saved });
  }
});

test("speaking over a reply that started after the chat opened cancels it on the server before the next question", async () => {
  await hearing(await open([], "tune-session-42"));
  await ask("What about turn three?", 2);
  const order = calls.map(({ method, path }) => `${method} ${path}`).filter((call) => call === CHAT || call === CANCEL_RUN);
  expect(order).toEqual([CHAT, CANCEL_RUN, CHAT]);
});

test("words show as a question while they are heard, then are sent once", async () => {
  await startVoice(await open());
  const heard = () => document.querySelector('[data-slot="aui_partial-question"]')?.textContent;
  act(() => {
    devices.receive({ type: "speech-start", utterance: 1 });
    devices.receive({ type: "partial", utterance: 1, text: "Where do I" });
  });
  expect(heard()).toBe("Where do I");
  act(() => devices.receive({ type: "partial", utterance: 1, text: "Where do I lose time?" }));
  expect(heard()).toBe("Where do I lose time?");
  expect(sent(CHAT)).toEqual([]);
  act(() => devices.receive({ type: "final", utterance: 1, text: "Where do I lose time?" }));
  await waitFor(() => expect(sent(CHAT)).toHaveLength(1));
  expect(heard()).toBeUndefined();
  expect(await screen.findAllByText("Where do I lose time?")).toHaveLength(1);
});

test("push to talk listens only while its button or key is held", async () => {
  settings = { ...settings, aiChatVoiceMode: "push-to-talk" };
  await startVoice(await open());
  const talk = button(m.ai_voice_hold_to_talk());
  const talking = () => talk.getAttribute("aria-pressed");
  const ends = () => devices.sockets.at(-1)!.sent.filter((message) => (message as { type?: string }).type === "end").length;
  talk.setPointerCapture = () => {};
  fireEvent.pointerDown(talk, { pointerId: 1 });
  expect(talking()).toBe("true");
  expect(ends()).toBe(0);
  fireEvent.pointerUp(talk, { pointerId: 1 });
  expect(talking()).toBe("false");
  expect(ends()).toBe(1);

  fireEvent.keyDown(talk, { key: " " });
  expect(talking()).toBe("true");
  fireEvent.keyUp(talk, { key: " " });
  expect(talking()).toBe("false");
  expect(ends()).toBe(2);
});

test("muting stops the microphone until it is unmuted", async () => {
  const page = await open();
  await startVoice(page);
  const { user } = page;
  await user.click(button(m.ai_voice_mute()));
  expect(status()).toBe(m.ai_voice_state_muted());
  expect(devices.tracks[0]!.enabled).toBe(false);
  await user.click(button(m.ai_voice_unmute()));
  expect(status()).toBe(m.ai_voice_state_listening());
  expect(devices.tracks[0]!.enabled).toBe(true);
});

test("the bar replaces the message box, and closing it brings the draft back", async () => {
  const page = await open();
  const box = () => screen.queryByRole<HTMLTextAreaElement>("textbox", { name: m.ai_chat_message_input() });
  await page.user.type(box()!, "Half a question");
  await startVoice(page);
  expect(box()).toBeNull();
  await page.user.click(button(m.ai_voice_stop()));
  expect(box()!.value).toBe("Half a question");
  expect(sent(CHAT)).toEqual([]);
});
