import { act, renderWithQueries, screen, testQueryClient } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { type ControlLabels, ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { useLiveEngineerStore } from "@raceiq/live-engineer/ui";
import type { EngineerConversationV1 } from "@raceiq/shared/racing/live/engineer-questions";
import { EngineerModelSetting } from "../../ui/settings/EngineerModelSetting";

const controlLabels = new Proxy({}, { get: (_labels, name) => () => String(name) }) as ControlLabels;
const answered = (modelSlow: boolean): EngineerConversationV1 => ({
  type: "race-engineer-conversation", questionId: "q", phase: "idle", question: "How far ahead?", answer: "Two seconds.", error: null, modelSlow,
});

afterEach(() => useLiveEngineerStore.setState({ conversation: null }));

test("slow answers advise a faster model for as long as the server calls the model slow", () => {
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);
  queryClient.setQueryData(["ai-providers"], []);
  renderWithQueries(<ControlLabelsProvider labels={controlLabels}><EngineerModelSetting title="Model" titleClassName="" /></ControlLabelsProvider>, queryClient);
  const receive = (modelSlow: boolean) => act(() => useLiveEngineerStore.setState({ conversation: answered(modelSlow) }));
  const warning = () => screen.queryByText(m.race_engineer_model_slow());
  receive(false);
  expect(warning()).toBeNull();
  receive(true);
  expect(warning()).not.toBeNull();
  receive(false);
  expect(warning()).toBeNull();
});
