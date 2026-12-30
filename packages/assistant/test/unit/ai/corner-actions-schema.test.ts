import { describe, expect, test } from "bun:test";
import { InputsCompareSchema } from "@raceiq/assistant/ai/inputs-compare-prompt";
import { renderAnalystSchemaForPrompt } from "@raceiq/game-sdk/ai/schemas";
import { CORNER_ACTIONS_PROMPT } from "@raceiq/shared/integrations/ai/prompt-snippets";

const action = (overrides: Record<string, unknown> = {}) => ({
  id: "a1",
  cornerKey: "T1",
  label: "T1",
  target: "A",
  path: "verdict",
  span: { start: 0, end: 2 },
  ...overrides,
});

const inputs = (actions: unknown[] = []) => ({
  verdict: "Lap A gains in T1.",
  segments: [{ name: "T1", deltaSeconds: -0.1, throttle: "x", brake: "x", steering: "x", action: "Brake later into T1.", severity: "minor" }],
  coaching: [],
  actions,
});

describe("corner action structured output", () => {
  test("inputs comparison schema defaults actions and drops malformed entries", () => {
    expect(InputsCompareSchema.parse(inputs()).actions).toEqual([]);
    const parsed = InputsCompareSchema.parse(inputs([action({ target: "A", path: "segments[0].action" }), action({ path: 7 })]));
    expect(parsed.actions).toHaveLength(1);
    expect(parsed.actions[0]?.target).toBe("A");
  });

  test("the game prompt schema includes actions", () => {
    expect(renderAnalystSchemaForPrompt()).toContain('"actions"');
  });

  test("the report prompt names the action fields", () => {
    expect(CORNER_ACTIONS_PROMPT).toContain("path");
    expect(CORNER_ACTIONS_PROMPT).toContain("span");
  });
});
