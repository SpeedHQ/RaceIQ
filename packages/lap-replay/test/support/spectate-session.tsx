import { act, answerRequests, controlLabels, fireEvent, renderWithQueries, screen, testQueryClient, waitFor } from "@raceiq/test-dom";
import type { LapReplayParts } from "@raceiq/client-platform/hooks/replay-parts";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import type { SemanticLapTelemetry, SpectateSegment } from "@raceiq/lap-replay-contracts";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { spyOn } from "bun:test";
import { useState } from "react";
import type { ReplayHost } from "../../contracts/host";
import { ReplayProvider } from "../../ui/host";
import { SpectateSession } from "../../ui/SpectateSession";
import { fakeRenderers, startedRenderer } from "./fake-renderer";
import { loadedParts, splitReplay } from "./replay-parts";
import { ownPage } from "./workspace-dock";
import { recording, replaySession, SEGMENTS } from "./workspace-session";

const HOST: ReplayHost = { customPages: true, DataContent: () => <p>Recorded values</p>, CompareAiPanel: () => null, TimeLossPanel: () => null };

/** iRacing records where the car is on the globe and no world position. */
export const GEOGRAPHIC = {
  channels: { "motion.latitude": (index: number) => 50 + index * 5e-5, "motion.longitude": (index: number) => 6 + index * 2e-5 },
  omit: ["motion.position-x", "motion.position-z", "motion.yaw"],
};

interface SessionOptions {
  gameId?: GameId;
  recordings?: { a?: Parameters<typeof recording>[0]; b?: Parameters<typeof recording>[0] };
  /** Changes a finished recording, for frames that are missing or wrong. */
  edit?: (lap: SemanticLapTelemetry) => void;
  lapA?: Partial<LapMeta>;
  lapB?: Partial<LapMeta>;
  otherLaps?: LapMeta[];
  segments?: readonly SpectateSegment[];
  routes?: Parameters<typeof answerRequests>[0];
  /** False leaves both recordings to the server. "parts" hands them over the way the page downloads them, as iRacing needs. */
  loaded?: boolean | "parts";
  /** True starts the scene, with a fake renderer to answer for it, see `startedRenderer`. */
  renderer?: boolean;
  /** Panels docked beside the scene instead of the first built-in page. */
  docked?: readonly string[];
}

/** Two laps of one track open in the real comparison replay. */
export async function openSpectate({ gameId = "fm-2023", recordings = {}, edit, lapA, lapB, otherLaps = [], segments = SEGMENTS, routes = {}, loaded = true, renderer = false, docked }: SessionOptions = {}) {
  const frames: FrameRequestCallback[] = [];
  spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => frames.push(callback));
  fakeRenderers();
  const calls = answerRequests({ "PUT /api/settings/panel-layouts/spectate-panel-width": { ok: true }, ...routes });
  const client = testQueryClient();
  const { comparison } = replaySession({ gameId });
  Object.assign(comparison.lapA, { gameId }, lapA);
  Object.assign(comparison.lapB!, { gameId }, lapB);
  const laps = [comparison.lapA, comparison.lapB] as LapMeta[];
  client.setQueryData(queryKeys.settings, { ...DEFAULT_DISPLAY_SETTINGS, panelLayouts: docked ? { "spectate-panel-width": ownPage(docked) } : {} });
  client.setQueryData(["laps", gameId], [...laps, ...otherLaps]);
  client.setQueryData(["track-boundaries", "2", gameId], null);
  client.setQueryData(["compare-line-spread", gameId, laps.map(({ id }) => id)], null);
  const parts: LapReplayParts[] = [];
  for (const [index, lap] of laps.entries()) {
    const { channels, ...options } = (index ? recordings.b : recordings.a) ?? {};
    const replay = recording({ lapId: lap.id, simulator: gameId, offset: index, ...options, channels: { "motion.yaw": () => Math.PI / 2, ...channels } });
    edit?.(replay);
    if (loaded === "parts") parts.push({
      source: { ...loadedParts(splitReplay(replay, []), [0]), summary: { insights: replay.insights, detectorCoverage: replay.detectorCoverage } },
      error: null, wholeLapError: null, isLoading: false, loading: { failedParts: [], summaryFailed: false, onCursor: () => {}, retry: () => {} },
    });
    else if (loaded) client.setQueryData(queryKeys.lapSemanticTelemetry(lap.id, gameId), replay);
  }
  const distance = { current: null as number | null };
  function Session({ active }: { active: boolean }) {
    const [telemetry, setTelemetry] = useState(true), [car, setCar] = useState(false), [ai, setAi] = useState(false);
    return <SpectateSession gameId={gameId} comparison={comparison as never} replays={parts.length ? { a: parts[0]!, b: parts[1]! } : undefined} active={active} outline={null} segments={segments} distanceRef={distance}
      onDistanceChange={(value) => { distance.current = value; }} aiOpen={ai} onAiOpenChange={setAi} telemetryOpen={telemetry} onTelemetryOpenChange={setTelemetry}
      carPanelOpen={car} onCarPanelOpenChange={setCar} panelHeaderTarget={null} />;
  }
  const page = (active: boolean) => <ControlLabelsProvider labels={controlLabels}><GameRouteProvider value={gameId}><ReplayProvider host={HOST}><Session active={active} /></ReplayProvider></GameRouteProvider></ControlLabelsProvider>;
  const view = renderWithQueries(page(true), client);
  const flush = () => act(async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    setImmediate(resolve);
    await promise;
  });
  /** Runs every waiting animation frame once at `now` milliseconds. */
  const frame = async (now = performance.now()) => {
    act(() => { for (const callback of frames.splice(0)) callback(now); });
    await flush();
  };
  await flush();
  if (renderer) {
    await frame();
    await waitFor(startedRenderer);
  }
  const clock = () => view.container.querySelector<HTMLElement>("[data-spectate-playback]")!.dataset;
  return {
    ...view, calls, laps, clock, flush, frame,
    show: (active: boolean) => view.rerender(page(active)),
    time: () => Number(clock().time),
    seek: (seconds: number) => fireEvent.change(screen.getByRole("slider", { name: "Replay position" }), { target: { value: String(seconds) } }),
    lock: () => screen.getByRole("switch", { name: "Lock cars to same track position" }),
    /** Presses keys while `element` has the focus. */
    press: async (element: Element, keys: string) => {
      act(() => (element as HTMLElement).focus());
      await view.user.keyboard(keys);
    },
  };
}
