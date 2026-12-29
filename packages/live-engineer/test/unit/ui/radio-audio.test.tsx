import { act, renderWithQueries, testQueryClient } from "@raceiq/test-dom";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { afterEach, expect, test } from "bun:test";
import { RadioAudio } from "../../../ui/audio/RadioAudio";

Object.assign(globalThis, { __RACEIQ_DEV_WS_TARGET__: undefined });
const native = { WebSocket: globalThis.WebSocket, AudioContext: globalThis.AudioContext };
afterEach(() => { Object.assign(globalThis, native); });

test("callout toggles keep the same player and socket, and leaving the page closes them", () => {
  const sockets: { url: string; closed: boolean }[] = [];
  const contexts: { closed: boolean }[] = [];
  Object.assign(globalThis, {
    WebSocket: class { url: string; closed = false; constructor(url: string) { this.url = url; sockets.push(this); } close() { this.closed = true; } },
    AudioContext: class { state = "suspended"; closed = false; constructor() { contexts.push(this); } close = async () => { this.closed = true; }; },
  });
  const settings = (toggles: object) => ({ ...DEFAULT_DISPLAY_SETTINGS, ...toggles });
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, settings({ radioSpotterEnabled: true, radioRaceEngineerEnabled: true }));
  let shown: unknown;
  function Page() {
    const { displaySettings } = useSettings();
    shown = [displaySettings.radioSpotterEnabled, displaySettings.radioRaceEngineerEnabled];
    return <RadioAudio />;
  }
  const { rerender, unmount } = renderWithQueries(<Page />, queryClient);
  for (const [radioSpotterEnabled, radioRaceEngineerEnabled] of [[true, false], [false, false], [true, true]]) {
    act(() => { queryClient.setQueryData(queryKeys.settings, settings({ radioSpotterEnabled, radioRaceEngineerEnabled })); });
    rerender(<Page />);
    expect(shown).toEqual([radioSpotterEnabled, radioRaceEngineerEnabled]);
    expect([sockets.map(({ closed }) => closed), contexts.map(({ closed }) => closed)]).toEqual([[false], [false]]);
  }
  expect(sockets[0]!.url).toEndWith("/api/live-engineer/audio?client=browser");
  unmount();
  expect([sockets[0]!.closed, contexts[0]!.closed]).toEqual([true, true]);
});
