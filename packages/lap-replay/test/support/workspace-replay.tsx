import { useState, type ReactElement } from "react";
import type { ReplaySession, SpectateController } from "@raceiq/lap-replay-contracts";
import type { ReplayDataProps, ReplayHost } from "../../contracts/host";
import { useCornerFocus } from "../../ui/corner-focus-react";
import { ReplayProvider } from "../../ui/host";
import { SingleReplaySession, type SingleReplaySessionProps } from "../../ui/SingleReplaySession";
import { SpectateView } from "../../ui/SpectateView";
import { SEGMENTS } from "./workspace-session";

function DataContent({ currentFrame, packetNumber }: ReplayDataProps) {
  return <dl><dt>Packet</dt><dd data-testid="packet">{packetNumber}</dd><dt>Speed</dt><dd data-testid="speed">{String(currentFrame?.values["motion.speed"])}</dd></dl>;
}
const HOST: ReplayHost = { customPages: true, DataContent, CompareAiPanel: () => <p>Comparison chat</p>, TimeLossPanel: ({ lap, reference }) => <output aria-label="Time loss laps">{reference ? `Lap ${lap.id} against lap ${reference.id}` : `Lap ${lap.id} alone`}</output> };

function Compare({ pair, controller }: { pair: ReplaySession; controller: SpectateController }) {
  const [telemetry, setTelemetry] = useState(false), [car, setCar] = useState(false), [ai, setAi] = useState(false);
  const cornerFocus = useCornerFocus(pair, SEGMENTS, controller);
  return <SpectateView pair={pair} controller={controller} segments={SEGMENTS} outline={null} cornerFocus={cornerFocus} panelHeaderTarget={null}
    telemetryOpen={telemetry} onTelemetryOpenChange={setTelemetry} carPanelOpen={car} onCarPanelOpenChange={setCar} aiOpen={ai} onAiOpenChange={setAi} />;
}
/** Two laps in the real comparison view. */
export function compareView(pair: ReplaySession, controller: SpectateController): ReactElement {
  return <ReplayProvider host={HOST}><Compare pair={pair} controller={controller} /></ReplayProvider>;
}

function Replay(props: Omit<SingleReplaySessionProps, "aiOpen" | "onAiOpenChange">) {
  const [ai, setAi] = useState(false);
  return <SingleReplaySession {...props} aiOpen={ai} onAiOpenChange={setAi} />;
}
/** One lap in the real replay view. */
export function replayView({ gameId, lap, replay, onController, customPages = true }: Pick<SingleReplaySessionProps, "gameId" | "lap" | "replay" | "onController"> & { customPages?: boolean }): ReactElement {
  return <ReplayProvider host={{ ...HOST, customPages }}>
    <Replay gameId={gameId} lap={lap} replay={replay} segments={SEGMENTS} outline={null} panelHeaderTarget={null} onController={onController} ai={() => <p>Lap chat</p>} />
  </ReplayProvider>;
}
