import { expect, test } from "bun:test";
import type { EngineerAskError, EngineerConversationPhase, EngineerConversationV1 } from "@raceiq/shared/racing/live/engineer-questions";
import { m } from "@raceiq/client-platform/messages";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EngineerConversation } from "../../../ui/radio/EngineerConversation";
import { TalkKeyStatus } from "../../../ui/settings/TalkKeySetting";

const render = (children: ReactNode) => renderToStaticMarkup(children);
const text = (value: string) => renderToStaticMarkup(createElement("i", null, value)).slice(3, -4);

function conversation(phase: EngineerConversationPhase, patch: Partial<EngineerConversationV1> = {}) {
  const state: EngineerConversationV1 = { type: "race-engineer-conversation", questionId: "q", phase, question: "How far ahead?", answer: "", error: null, modelSlow: false, ...patch };
  return render(<EngineerConversation conversation={state} onCancel={() => {}} onOpenSettings={() => {}} />);
}

test("nothing received yet is idle, with a live region ready for the first phase", () => {
  const html = render(<EngineerConversation conversation={null} onCancel={() => {}} onOpenSettings={() => {}} />);
  expect(html).toContain('aria-live="polite"');
  expect(html).not.toContain(text(m.race_engineer_ask_question()));
});

test("a question can be cancelled only while it is checking or answering", () => {
  for (const phase of ["checking", "answering"] as const) {
    const html = conversation(phase, { answer: phase === "answering" ? "Two seconds." : "" });
    expect(html).toContain(text(phase === "checking" ? m.race_engineer_ask_phase_checking() : m.race_engineer_ask_phase_answering()));
    expect(html).toContain(text(m.race_engineer_ask_cancel()));
  }
  const done = conversation("idle", { answer: "Two seconds." });
  expect(done).toContain(text(m.race_engineer_ask_phase_done()));
  expect(done).toContain("Two seconds.");
  expect(done).not.toContain(text(m.race_engineer_ask_cancel()));
});

test("every failure keeps the question and gives its own reason", () => {
  const reasons: Record<EngineerAskError, string> = {
    "no-live-session": m.race_engineer_ask_error_no_session(),
    "missing-provider": m.race_engineer_ask_error_provider_missing(),
    "provider-failed": m.race_engineer_ask_error_provider_failed(),
    timeout: m.race_engineer_ask_error_timeout(),
    cancelled: m.race_engineer_ask_error_cancelled(),
    "session-changed": m.race_engineer_ask_error_session_changed(),
  };
  for (const [error, reason] of Object.entries(reasons) as [EngineerAskError, string][]) {
    const html = conversation("failed", { error });
    expect(html).toContain("How far ahead?");
    expect(html).toContain('role="alert"');
    expect(html).toContain(text(reason));
    expect(html.includes(text(m.race_engineer_ask_open_settings()))).toBe(error === "missing-provider");
  }
});

test("the talk key says where it works and why it does not", () => {
  const status = (savedKey: string, registered: boolean | null) => render(<TalkKeyStatus savedKey={savedKey} hideHotkey="Alt+1" registered={registered} />);
  expect(status("F13", true)).toContain(text(m.race_engineer_talk_key_registered()));
  expect(status("F13", false)).toContain(text(m.race_engineer_talk_key_in_use()));
  expect(status("F13", null)).toContain(text(m.race_engineer_talk_key_focus_only()));
  expect(status("Alt+1", true)).toContain(text(m.race_engineer_talk_key_reserved()));
});
