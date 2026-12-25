import { expect, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { type ControlLabels, ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EngineerModelSetting, engineerModelPatch } from "../../ui/settings/EngineerModelSetting";

const noText = () => "";
const controlLabels: ControlLabels = {
  cancel: noText, clear: noText, close: noText, moreInfo: noText, noData: noText,
  noResults: noText, notePlaceholder: noText, noteTitle: noText, save: noText, search: noText,
};
const text = (value: string) => renderToStaticMarkup(createElement("i", null, value)).slice(3, -4);

function render(raceEngineerProvider: "" | "gemini", raceEngineerModel: string) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(queryKeys.settings, { ...DEFAULT_DISPLAY_SETTINGS, geminiApiKeySet: true, raceEngineerProvider, raceEngineerModel });
  queryClient.setQueryData(["ai-providers"], [{ id: "gemini", name: "Gemini" }]);
  queryClient.setQueryData(["ai-models", "gemini"], { gemini: [{ id: "gemini-flash-latest", name: "Flash" }] });
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <ControlLabelsProvider labels={controlLabels}><EngineerModelSetting title="Model" titleClassName="" /></ControlLabelsProvider>
    </QueryClientProvider>,
  );
}

test("an empty provider falls back to AI Chat, and a chosen one is saved only with a model", () => {
  expect(engineerModelPatch({ provider: "", model: "left-over" })).toEqual({ raceEngineerProvider: "", raceEngineerModel: "" });
  expect(engineerModelPatch({ provider: "gemini", model: "" })).toBeNull();
  expect(engineerModelPatch({ provider: "gemini", model: "gemini-flash-latest" })).toEqual({ raceEngineerProvider: "gemini", raceEngineerModel: "gemini-flash-latest" });
});

test("the model setting shows the fallback when empty and asks for a missing model", () => {
  const empty = render("", "");
  expect(empty).toContain(text(m.race_engineer_use_chat_settings()));
  expect(empty).not.toContain('id="race-engineer-model"');
  expect(empty).toContain(text(m.race_engineer_privacy()));
  expect(render("gemini", "")).toContain(text(m.race_engineer_model_required()));
  const chosen = render("gemini", "gemini-flash-latest");
  expect(chosen).toContain("Flash");
  expect(chosen).toContain(text(m.race_engineer_fast_model_hint()));
  expect(chosen).not.toContain(text(m.race_engineer_model_required()));
});
