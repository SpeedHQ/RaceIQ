import { act, controlLabels, fireEvent, renderWithQueries, screen, waitFor } from "@raceiq/test-dom";
import { expect, spyOn } from "bun:test";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { useCornerFocusController } from "@raceiq/client-platform/stores/corner-focus";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import type { CornerAction, ReplaySession, SpectateController, SpectateSegment } from "@raceiq/lap-replay-contracts";
import type { ReplayHost } from "../../contracts/host";
import { useCornerFocus } from "../../ui/corner-focus-react";
import { ReplayProvider } from "../../ui/host";
import { SingleReplaySession, type SingleReplaySessionProps } from "../../ui/SingleReplaySession";
import { prepareSpectateLap } from "../../ui/spectate-replay";
import { SpectateView } from "../../ui/SpectateView";
import type { SpectateSceneReply, SpectateSceneRequest } from "../../ui/spectate-scene-worker-protocol";
import { recording, replaySession, TRACK_LENGTH } from "./workspace-session";

/** Stands in for the 3D renderer: keeps what the page sends and answers when told to. */
interface SceneWorker { sent: SpectateSceneRequest[]; reply: (message: SpectateSceneReply) => void }

/** A clock the test moves, a canvas without pixels and a renderer that only listens. Undone by `mock.restore()`. */
export function replayStage() {
  let now = 0, nextFrame = 1;
  const frames = new Map<number, FrameRequestCallback>();
  const workers: SceneWorker[] = [];
  spyOn(performance, "now").mockImplementation(() => now);
  spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => { frames.set(nextFrame, callback); return nextFrame++; });
  spyOn(globalThis, "cancelAnimationFrame").mockImplementation((id) => { frames.delete(id); });
  spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => null);
  spyOn(globalThis, "Worker").mockImplementation((() => {
    const sent: SpectateSceneRequest[] = [];
    const worker = { onmessage: null as ((event: MessageEvent<SpectateSceneReply>) => void) | null, postMessage: (message: SpectateSceneRequest) => { sent.push(message); }, terminate() {} };
    workers.push({ sent, reply: (data) => { act(() => worker.onmessage?.({ data } as MessageEvent<SpectateSceneReply>)); } });
    return worker;
  }) as never);
  spyOn(globalThis, "IntersectionObserver").mockImplementation(((onChange: IntersectionObserverCallback) => {
    const observer = { observe: (target: Element) => { onChange([{ target, isIntersecting: true } as IntersectionObserverEntry], observer as never); }, disconnect() {} };
    return observer;
  }) as never);
  Object.assign(HTMLCanvasElement.prototype, { transferControlToOffscreen: () => ({}) });
  /** Lets the replay clock run, one drawn frame every 50 ms. */
  const run = (seconds: number) => {
    for (const end = now + seconds * 1000; now < end;) {
      now += 50;
      const waiting = [...frames.values()];
      frames.clear();
      act(() => { for (const callback of waiting) callback(now); });
    }
  };
  return {
    run,
    /** The page starts its renderer after the first drawn frame. */
    scene: async (): Promise<SceneWorker> => {
      run(0.05);
      await waitFor(() => expect(workers).not.toHaveLength(0));
      return workers.at(-1)!;
    },
  };
}

const SEGMENTS: readonly SpectateSegment[] = [
  { name: "Lesmo", type: "corner", number: 1, startFrac: 0, endFrac: 0.25 },
  { name: "Back straight", type: "straight", startFrac: 0.25, endFrac: 0.5 },
  { name: "Ascari", type: "corner", number: 2, startFrac: 0.5, endFrac: 0.75 },
  { name: "Main straight", type: "straight", startFrac: 0.75, endFrac: 1 },
];
/** The road the recorded laps of `workspace-session` drive on. */
const OUTLINE = Array.from({ length: 121 }, (_, index) => ({ x: index * 5, z: 0 }));
const HOST: ReplayHost = { customPages: true, DataContent: ({ packetNumber }) => <output aria-label="Packet">{packetNumber}</output>, CompareAiPanel: CornerButtons, TimeLossPanel: () => null };

export const cornerAction = (corner: 1 | 2, target: CornerAction["target"]): CornerAction =>
  ({ id: `${target}-${corner}`, cornerKey: `t${corner}`, label: `Turn ${corner}`, target, span: { start: 0, end: 6 } });

/** Stands in for an answer with corner links; the real links are tested where they are drawn. */
export function CornerButtons({ actions = [cornerAction(2, "A"), cornerAction(2, "B"), cornerAction(2, "linked")] }: { actions?: readonly CornerAction[] }) {
  const { focus } = useCornerFocusController();
  return <>{actions.map((action) => (
    <button key={action.id} type="button" onClick={(event) => focus(action, { loop: event.shiftKey })}>Show {action.label} for {action.target}</button>
  ))}</>;
}

/** The page around a replay session: game, control labels and the app's own panels. */
export const page = (ui: React.ReactElement, gameId: ReplaySession["gameId"]) => (
  <ControlLabelsProvider labels={controlLabels}>
    <GameRouteProvider value={gameId}><ReplayProvider host={HOST}>{ui}</ReplayProvider></GameRouteProvider>
  </ControlLabelsProvider>
);

type ReplayProps = Pick<SingleReplaySessionProps, "gameId" | "lap" | "replay"> & Partial<SingleReplaySessionProps>;
export function Replay(props: ReplayProps) {
  return <SingleReplaySession segments={SEGMENTS} outline={OUTLINE} panelHeaderTarget={null} ai={() => null} aiOpen onAiOpenChange={() => {}} {...props} />;
}
export function openReplay(props: ReplayProps) {
  return renderWithQueries(page(<Replay {...props} />, props.gameId));
}

/** Lap B drives the same road at four fifths of lap A's speed, so it reaches every corner later. */
export function slowerRival(gameId: ReplaySession["gameId"] = "fm-2023"): ReplaySession {
  const slow = recording({ lapId: 2, simulator: gameId, offset: 1, channels: { "timing.distance-traveled": (index) => index * 4, "motion.position-x": (index) => index * 4 } });
  return { ...replaySession({ gameId }), b: { ...prepareSpectateLap(slow), trackLengthM: TRACK_LENGTH } };
}

function Compare({ pair, controller }: { pair: ReplaySession; controller: SpectateController }) {
  const cornerFocus = useCornerFocus(pair, SEGMENTS, controller);
  return <SpectateView pair={pair} controller={controller} segments={SEGMENTS} outline={OUTLINE} cornerFocus={cornerFocus} panelHeaderTarget={null}
    telemetryOpen onTelemetryOpenChange={() => {}} carPanelOpen={false} onCarPanelOpenChange={() => {}} aiOpen onAiOpenChange={() => {}} />;
}
export function openCompare(pair: ReplaySession, controller: SpectateController) {
  return renderWithQueries(page(<Compare pair={pair} controller={controller} />, pair.gameId));
}

const seekBar = () => screen.getByRole<HTMLInputElement>("slider", { name: "Replay position" });
export const replayTime = () => Number(seekBar().value);
export const seekTo = (seconds: number) => fireEvent.change(seekBar(), { target: { value: String(seconds) } });
export const isPlaying = () => screen.queryByRole("button", { name: "Pause replay" }) !== null;
/** Each stretch marked on the map, as fractions of the lap. */
export const markedStretches = (side: "a" | "b") => [...document.querySelectorAll(`[data-corner-focus-side="${side}"]`)]
  .map((line) => [Number(line.getAttribute("data-corner-focus-start")), Number(line.getAttribute("data-corner-focus-end"))]);
