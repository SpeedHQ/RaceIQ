import { answerRequests, renderWithQueries, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { useState } from "react";
import { AiPanelMenu } from "../../src/components/analyse/AiPanelMenu";
import { CompareAiPanel } from "../../src/components/comparison/CompareAiPanel";
import { ControlLabelsHost } from "../../src/features/control-labels-host";

afterEach(() => { mock.restore(); });

function ComparePanel() {
  const [header, setHeader] = useState<HTMLDivElement | null>(null);
  return <ControlLabelsHost>
    <div ref={setHeader} />
    {header && <CompareAiPanel headerTarget={header} panelOpen lapA={{ id: 3, label: "Lap 3", lapTime: 90 }} lapB={{ id: 4, label: "Lap 4", lapTime: 91 }} />}
  </ControlLabelsHost>;
}

test("the comparison's AI header folds the analysis away and clears only this pair's chat", async () => {
  const calls = answerRequests({
    "DELETE /api/laps/3/compare/4/chat": { ok: true },
    "GET /api/laps/3/compare/4/chat": [],
    "POST /api/laps/3/compare/4/inputs-analyse": {},
    "GET /api/settings": {},
  });
  const { user } = renderWithQueries(<ComparePanel />);
  await user.click(await screen.findByRole("button", { name: "Collapse AI Analysis" }));
  const expand = screen.getByRole("button", { name: "Expand AI Analysis" });
  expect(expand.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole("button", { name: "Clear chat" })).toBeDefined();
  await user.click(expand);
  expect(screen.getByRole("button", { name: "Collapse AI Analysis" }).getAttribute("aria-expanded")).toBe("true");

  await user.click(screen.getByRole("button", { name: "Clear chat" }));
  await waitFor(() => expect(calls.filter(({ method }) => method === "DELETE").map(({ path }) => path)).toEqual(["/api/laps/3/compare/4/chat"]));
});

test("a single lap's AI header lists what Manage can clear and runs the one picked", async () => {
  const cleared: string[] = [];
  const { user } = renderWithQueries(<AiPanelMenu onClearChat={() => cleared.push("chat")} onClearAnalysis={() => cleared.push("analysis")} onClearAll={() => cleared.push("all")} />);
  await user.click(screen.getByRole("button", { name: "Manage" }));
  expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual(["Clear chat only", "Clear analysis (keep chat)", "Clear all"]);
  await user.keyboard("{Escape}");
  expect(cleared).toEqual([]);
  await user.click(screen.getByRole("button", { name: "Manage" }));
  await user.click(await screen.findByRole("menuitem", { name: "Clear chat only" }));
  expect(cleared).toEqual(["chat"]);
});
