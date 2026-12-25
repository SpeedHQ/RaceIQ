import { expect, test } from "bun:test";
import type { EngineerAskError, EngineerConversationPhase, EngineerConversationV1 } from "@raceiq/shared/racing/live/engineer-questions";
import type { ComponentProps, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { LiveEngineerHost } from "../../../contracts/ui-host";
import { LiveEngineerProvider } from "../../../ui/host";
import { EngineerConversation } from "../../../ui/radio/EngineerConversation";
import { EngineerQuestionSettings, engineerModelPatch } from "../../../ui/settings/EngineerQuestionSettings";
import { TalkKeyStatus } from "../../../ui/settings/TalkKeySetting";

const m = new Proxy({}, { get: (_target, key) => () => String(key) });
const Button = ({ children, onClick: _onClick, ...props }: ComponentProps<"button"> & { variant?: string; size?: string }) => <button {...props}>{children}</button>;

function hostWith(provider: string, model: string): LiveEngineerHost {
  return {
    m,
    Button,
    voiceInputUi: { m, Button, formatBytes: String },
    useSettings: () => ({ displaySettings: { raceEngineerProvider: provider, raceEngineerModel: model, raceEngineerTalkKey: "", raceEngineerWakeWord: false, liveEngineerCalloutLanguage: "en", aiChatVoiceMode: "auto" } }),
    useSaveSettings: () => ({ mutate() {} }),
    useOverlayHostStatus: () => undefined,
    aiSettings: {
      useKeyStatus: () => ({ gemini: true }),
      useAiModelData: () => ({ aiModels: { gemini: [{ id: "gemini-flash-latest", name: "Flash" }] }, aiModelsFetching: false, aiModelsError: false, modelsRefreshing: false, refreshModels: { mutate() {} } }),
      modelsOrFallback: (_provider: string, models: unknown[]) => models,
      defaultModelForProvider: () => "",
      AiProviderPicker: ({ value, emptyLabel }: { value: string; emptyLabel?: string }) => <output>{value || emptyLabel}</output>,
      AiModelPicker: ({ value }: { value: string }) => <output>model:{value}</output>,
    },
  } as unknown as LiveEngineerHost;
}

const render = (children: ReactNode, host = hostWith("", "")) => renderToStaticMarkup(<LiveEngineerProvider host={host}>{children}</LiveEngineerProvider>);

function conversation(phase: EngineerConversationPhase, patch: Partial<EngineerConversationV1> = {}) {
  const state: EngineerConversationV1 = { type: "race-engineer-conversation", questionId: "q", phase, question: "How far ahead?", answer: "", error: null, modelSlow: false, ...patch };
  return render(<EngineerConversation conversation={state} onCancel={() => {}} onOpenSettings={() => {}} />);
}

test("nothing received yet is idle, with a live region ready for the first phase", () => {
  const html = render(<EngineerConversation conversation={null} onCancel={() => {}} onOpenSettings={() => {}} />);
  expect(html).toContain('aria-live="polite"');
  expect(html).not.toContain("race_engineer_");
});

test("a question can be cancelled only while it is checking or answering", () => {
  for (const phase of ["checking", "answering"] as const) {
    const html = conversation(phase, { answer: phase === "answering" ? "Two seconds." : "" });
    expect(html).toContain(`race_engineer_ask_phase_${phase}`);
    expect(html).toContain("race_engineer_ask_cancel");
  }
  const done = conversation("idle", { answer: "Two seconds." });
  expect(done).toContain("race_engineer_ask_phase_done");
  expect(done).toContain("Two seconds.");
  expect(done).not.toContain("race_engineer_ask_cancel");
});

test("every failure keeps the question and gives its own reason", () => {
  const texts: Record<EngineerAskError, string> = {
    "no-live-session": "race_engineer_ask_error_no_session",
    "missing-provider": "race_engineer_ask_error_provider_missing",
    "provider-failed": "race_engineer_ask_error_provider_failed",
    timeout: "race_engineer_ask_error_timeout",
    cancelled: "race_engineer_ask_error_cancelled",
    "session-changed": "race_engineer_ask_error_session_changed",
  };
  for (const [error, text] of Object.entries(texts) as [EngineerAskError, string][]) {
    const html = conversation("failed", { error });
    expect(html).toContain("How far ahead?");
    expect(html).toContain('role="alert"');
    expect(html).toContain(text);
    expect(html.includes("race_engineer_ask_open_settings")).toBe(error === "missing-provider");
  }
});

test("an empty provider falls back to AI Chat, and a chosen one is saved only with a model", () => {
  expect(engineerModelPatch({ provider: "", model: "left-over" })).toEqual({ raceEngineerProvider: "", raceEngineerModel: "" });
  expect(engineerModelPatch({ provider: "gemini", model: "" })).toBeNull();
  expect(engineerModelPatch({ provider: "gemini", model: "gemini-flash-latest" })).toEqual({ raceEngineerProvider: "gemini", raceEngineerModel: "gemini-flash-latest" });
});

test("settings show the fallback when empty and ask for a missing model", () => {
  const empty = render(<EngineerQuestionSettings />);
  expect(empty).toContain("race_engineer_use_chat_settings");
  expect(empty).not.toContain("model:");
  expect(empty).toContain("race_engineer_privacy");
  expect(render(<EngineerQuestionSettings />, hostWith("gemini", ""))).toContain("race_engineer_model_required");
  const chosen = render(<EngineerQuestionSettings />, hostWith("gemini", "gemini-flash-latest"));
  expect(chosen).toContain("model:gemini-flash-latest");
  expect(chosen).toContain("race_engineer_fast_model_hint");
  expect(chosen).not.toContain("race_engineer_model_required");
});

test("the talk key says where it works and why it does not", () => {
  const status = (savedKey: string, registered: boolean | null) => render(<TalkKeyStatus savedKey={savedKey} hideHotkey="Alt+1" registered={registered} />);
  expect(status("F13", true)).toContain("race_engineer_talk_key_registered");
  expect(status("F13", false)).toContain("race_engineer_talk_key_in_use");
  expect(status("F13", null)).toContain("race_engineer_talk_key_focus_only");
  expect(status("Alt+1", true)).toContain("race_engineer_talk_key_reserved");
});
