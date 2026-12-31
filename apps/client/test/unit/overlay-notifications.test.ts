import { expect, test } from "bun:test";
import { queryClient } from "@raceiq/client-platform/query/queryClient";
import { handleWebSocketMessage } from "../../src/lib/websocket-messages";

const keys = {
  displayed: ["overlays", "layout", "displayed"],
  active: ["overlays", "layout", "active", "acc"],
  presets: ["overlays", "presets", "acc"],
  host: ["overlays", "host"],
};

function refreshedBy(type: string): string[] {
  for (const queryKey of Object.values(keys)) queryClient.setQueryData(queryKey, {});
  handleWebSocketMessage({ type });
  const refreshed = Object.entries(keys).filter(([, queryKey]) => queryClient.getQueryState(queryKey)!.isInvalidated).map(([name]) => name);
  queryClient.clear();
  return refreshed;
}

test("an overlay change saved elsewhere reloads what it changed", () => {
  expect(refreshedBy("overlay-layout-updated")).toEqual(["displayed", "active"]);
  expect(refreshedBy("overlay-presets-updated")).toEqual(["presets"]);
});
