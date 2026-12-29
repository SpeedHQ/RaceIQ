import { fireEvent, renderWithQueries, screen, testQueryClient, waitFor } from "@raceiq/test-dom";
import { m } from "@raceiq/client-platform/messages";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import type { ReactElement } from "react";
import { LiveEngineerVoiceSettings } from "../../../ui/settings/LiveEngineerVoiceSettings";
import { RadioAudioSettings } from "../../../ui/radio/RadioSettings";

const label = () => "";
const labels = { cancel: m.common_cancel, clear: label, close: m.common_close, moreInfo: label, noData: label, noResults: label, notePlaceholder: label, noteTitle: label, save: m.common_save, search: label };

/** Answers the settings and voice requests in memory and returns the changes the page sends. */
function openSettings(ui: ReactElement, answers: Record<string, object> = {}) {
  const settings: Record<string, unknown> = { ...DEFAULT_DISPLAY_SETTINGS };
  const sent: [path: string, body: unknown][] = [];
  const answer = async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), "http://localhost");
    if (init?.method !== undefined && init.method !== "GET") {
      const body: unknown = JSON.parse(String(init.body));
      sent.push([pathname, body]);
      if (pathname === "/api/settings") Object.assign(settings, body);
      return Response.json({ ok: true });
    }
    return Response.json(pathname === "/api/settings" ? settings : answers[pathname] ?? {});
  };
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(answer, { preconnect: fetch.preconnect }));
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, { ...settings });
  return { ...renderWithQueries(<ControlLabelsProvider labels={labels}>{ui}</ControlLabelsProvider>, queryClient), sent };
}

afterEach(() => { mock.restore(); });

test("a new radio volume is saved, then heard once at that volume", async () => {
  const { sent } = openSettings(<RadioAudioSettings />);
  const volume = screen.getByRole<HTMLInputElement>("slider", { name: /^Radio volume/ });
  fireEvent.blur(volume);
  expect(sent).toEqual([]);
  fireEvent.change(volume, { target: { value: "42" } });
  expect(sent).toEqual([]);
  fireEvent.pointerUp(volume);
  await waitFor(() => expect(sent).toEqual([["/api/settings", { radioVolume: 0.42 }], ["/api/live-engineer/radio-test", { volume: 0.42 }]]));
});

test("a chosen voice is saved", async () => {
  const voice = (voiceId: string, displayName: string) => ({ voiceId, displayName, source: "pack" });
  const { user, sent } = openSettings(<LiveEngineerVoiceSettings />, {
    "/api/live-engineer/voices": { language: "en", selectedVoiceId: "amy", voices: [voice("amy", "Amy"), voice("joe", "Joe")] },
    "/api/live-engineer/voice-packs": { packs: [{ language: "en", installedVersion: "1", installing: false }], download: null },
  });
  const select = screen.getByRole<HTMLInputElement>("combobox", { name: "Voice" });
  await waitFor(() => expect(select.value).toBe("Amy"));
  await user.click(select);
  await user.click(await screen.findByRole("option", { name: "Joe" }));
  await waitFor(() => expect(sent).toEqual([["/api/live-engineer/voices/selected", { voiceId: "joe" }]]));
});

test("a missing speech program is named, and the callout language can still be chosen", async () => {
  const { user, sent } = openSettings(<LiveEngineerVoiceSettings />, {
    "/api/live-engineer/tts": { state: "unavailable", reason: "not-found", detail: "pocket-tts not found on PATH" },
    "/api/live-engineer/voices": { voices: [], selectedVoiceId: null },
    "/api/live-engineer/voice-packs": { packs: ["en", "de", "fr", "it", "es", "pt", "nl"].map((language) => ({ language, installedVersion: "1", installing: false })), download: null },
  });
  expect(await screen.findByText("Pocket TTS unavailable: pocket-tts not found on PATH")).toBeDefined();
  const language = screen.getByRole<HTMLInputElement>("combobox", { name: "Callout language" });
  await user.click(language);
  expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual(["Default (English)", "English", "Deutsch", "Français", "Italiano", "Español", "Português", "Nederlands"]);
  await user.click(screen.getByRole("option", { name: "Deutsch" }));
  await waitFor(() => expect(sent).toEqual([["/api/settings", { liveEngineerCalloutLanguage: "de" }]]));
  await waitFor(() => expect(language.value).toBe("Deutsch"));
});
