import { answerRequests, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { useState } from "react";
import { CompareAiPanel } from "../../src/components/comparison/CompareAiPanel";
import { renderPage } from "../support/app-page";
import { ControlLabelsHost } from "../../src/features/control-labels-host";

afterEach(() => { mock.restore(); });

function ComparePanel() {
  const [header, setHeader] = useState<HTMLDivElement | null>(null);
  return <ControlLabelsHost>
    <div ref={setHeader} />
    {header && <CompareAiPanel headerTarget={header} lapA={{ id: 3, label: "Lap 3", lapTime: 90 }} lapB={{ id: 4, label: "Lap 4", lapTime: 91 }} />}
  </ControlLabelsHost>;
}

test("the comparison's AI header clears only this pair's chat", async () => {
  const calls = answerRequests({
    "DELETE /api/laps/3/compare/4/chat": { ok: true },
    "GET /api/laps/3/compare/4/chat": [],
    "GET /api/settings": {},
  });
  const { user } = await renderPage(ComparePanel, { path: "/acc/compare" });
  await user.click(await screen.findByRole("button", { name: "Clear chat" }));
  await waitFor(() => expect(calls.filter(({ method }) => method === "DELETE").map(({ path }) => path)).toEqual(["/api/laps/3/compare/4/chat"]));
});
