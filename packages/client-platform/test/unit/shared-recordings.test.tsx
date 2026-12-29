import { answerRequests, renderWithQueries, testQueryClient } from "@raceiq/test-dom";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { afterEach, expect, mock, test } from "bun:test";
import { useLapComparison, useLapSemanticTelemetry } from "../../src/hooks/laps";
import { GameRouteProvider } from "../../src/stores/game";

afterEach(() => { mock.restore(); });

const ready = (id: number) => ({ id, processing: { state: "ready", stage: null, error: null } }) as LapMeta;

function Compare() { useLapComparison(1, 2); return null; }
function Spectate() {
  useLapSemanticTelemetry(1, undefined, true);
  useLapSemanticTelemetry(2, undefined, true);
  return null;
}

for (const [name, View, expected] of [
  ["the aligned comparison", Compare, ["POST /api/laps/aligned-telemetry"]],
  ["both recordings", Spectate, ["GET /api/laps/1/semantic-telemetry", "GET /api/laps/2/semantic-telemetry"]],
] as const) {
  test(`leaving and returning while ${name} still load asks for nothing twice`, async () => {
    const never = () => new Promise(() => {});
    const calls = answerRequests(Object.fromEntries(expected.map((route) => [route, never])));
    const client = testQueryClient();
    client.setQueryData(["laps", "acc"], [ready(1), ready(2)]);
    const page = (shown: number) => <GameRouteProvider value="acc">{Array.from({ length: shown }, (_, index) => <View key={index} />)}</GameRouteProvider>;
    const { rerender, unmount } = renderWithQueries(page(1), client);
    rerender(page(2));
    unmount();
    renderWithQueries(page(1), client);
    expect(calls.map(({ method, path }) => `${method} ${path}`)).toEqual([...expected]);
  });
}
