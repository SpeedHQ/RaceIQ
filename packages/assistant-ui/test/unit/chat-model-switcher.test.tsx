import { answerRequests, controlLabels, renderWithQueries, screen, testQueryClient } from "@raceiq/test-dom";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { afterEach, expect, mock, test } from "bun:test";
import { ChatModelSwitcher } from "../../ui/ai-chat/ChatModelSwitcher";

afterEach(() => mock.restore());

test.each([
  ["a remote server has no default model", "https://opencode.ai/zen/go/v1", "", ""],
  ["a remote server shows the chosen model", "https://opencode.ai/zen/go/v1", "glm", "glm"],
  ["a local server uses its default model", "http://localhost:1234/v1", "", "local-model"],
])("%s", async (_name, localEndpoint, chatModel, shown) => {
  answerRequests({ "GET /api/ai-models": { "openai-compatible": [{ id: "glm", name: "glm" }], _localEndpoint: localEndpoint } });
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, { ...DEFAULT_DISPLAY_SETTINGS, chatProvider: "openai-compatible", chatModel, localEndpoint });
  const { user } = renderWithQueries(<ControlLabelsProvider labels={controlLabels}><ChatModelSwitcher /></ControlLabelsProvider>, queryClient);
  const picker = screen.getByRole<HTMLInputElement>("combobox", { name: "Model" });
  expect(picker.value).toBe(shown);
  await user.click(picker);
  await screen.findByRole("option", { name: "glm" });
  expect(screen.queryAllByRole("option", { name: "local-model" })).toHaveLength(shown === "local-model" ? 1 : 0);
});
