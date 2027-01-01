import { useRef, useState } from "react";
import type { Meta, StoryObj } from "@storybook/tanstack-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect } from "storybook/test";
import { SingleReplaySession, SpectateSession } from "@raceiq/lap-replay/ui";
import type { SemanticLapTelemetry, SpectateLap } from "@raceiq/lap-replay-contracts";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ComparisonData } from "@raceiq/shared/racing/comparison/types";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { LapReplayHostProvider } from "../features/lap-replay-host";
import { lapA, lapB, segments, session, TRACK_LENGTH } from "./fixtures/spectate-laps";
import { useStoryApi } from "./story-api";

type RendererOutcome = "ready" | "starting" | "failed" | "missing-car";
type RendererReply = { type: "dataset"; changed: Record<string, string> } | { type: "ready"; ready: true } | { type: "error"; message: string } | { type: "disposed" };

const drawn = (sideBState: string): RendererReply[] => [{ type: "dataset", changed: { sceneRendered: "true", sideAState: "ready", sideBState } }, { type: "ready", ready: true }];
const RENDERER_REPLIES: Record<RendererOutcome, RendererReply[]> = {
  ready: drawn("ready"),
  starting: [],
  failed: [{ type: "error", message: "scene.renderer-init" }],
  "missing-car": drawn("model-unavailable"),
};

/** Answers for the 3D renderer's worker during one story and returns the function that restores the browser's workers. */
function serveRenderer(outcome: RendererOutcome) {
  const BrowserWorker = window.Worker;
  class RendererWorker extends EventTarget {
    onmessage: ((event: { data: RendererReply }) => void) | null = null;
    postMessage({ type }: { type: string }) {
      const replies: RendererReply[] = type === "init" ? RENDERER_REPLIES[outcome] : type === "dispose" ? [{ type: "disposed" }] : [];
      queueMicrotask(() => { for (const data of replies) this.onmessage?.({ data }); });
    }
    terminate() {}
  }
  window.Worker = new Proxy(BrowserWorker, {
    construct: (target, [url, options]: [string | URL, WorkerOptions?]) => options?.name === "raceiq-replay-renderer" ? new RendererWorker() : new target(url, options),
  });
  return () => { window.Worker = BrowserWorker; };
}

function lapMeta(id: number, gameId: GameId, lap: SpectateLap): LapMeta {
  return {
    id, gameId, sessionId: 7, lapNumber: id, lapTime: lap.duration, isValid: true, classification: null, createdAt: "2026-12-01T12:00:00Z", carId: "1", trackId: "2",
    processing: { state: "ready", stage: null, error: null },
    tyreCompound: id === 1 ? "hard" : "wet",
  } as LapMeta;
}

function recording(lapId: number, simulator: GameId, lap: SpectateLap): SemanticLapTelemetry {
  return {
    lapId, requestedSemanticIds: [], insights: [], detectorCoverage: [],
    envelopes: lap.samples.map(({ time, distance, values }, sequence) => {
      const at = { domain: "session", milliseconds: Math.round(time * 1000) };
      const recorded = { ...values, "timing.current-lap": time, "timing.distance-traveled": distance, "motion.position-x": distance, "motion.position-z": lapId, "motion.yaw": Math.PI / 2, "fuel.ers-deploy-mode": lapId };
      return { sequence, simulator, observedAt: at, receivedAt: at, values: Object.entries(recorded).map(([semanticId, value]) => ({ semanticId, value })) };
    }),
  } as unknown as SemanticLapTelemetry;
}

const carPanelOnly = (docked: string) => ({
  widths: {}, railWidth: null, docked: [docked], order: [docked], knownPresets: ["classic", "basics", "current", "corners", "car", "braking", "traction", "hybrid"], pages: [], activePage: 0,
});

function storyClient(gameId: GameId, laps: readonly LapMeta[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(queryKeys.settings, {
    ...DEFAULT_DISPLAY_SETTINGS, panelLayouts: { "replay-panel-width": carPanelOnly("replay-car-panel"), "spectate-panel-width": carPanelOnly("spectate-2d-panel") },
  });
  client.setQueryData(["laps", gameId], laps);
  client.setQueryData(["track-boundaries", "2", gameId], null);
  client.setQueryData(["compare-line-spread", gameId, laps.map(({ id }) => id)], null);
  client.setQueryData(queryKeys.lapSemanticTelemetry(1, gameId), recording(1, gameId, lapA));
  client.setQueryData(queryKeys.lapSemanticTelemetry(2, gameId), recording(2, gameId, lapB));
  return client;
}

function Comparison({ gameId, laps }: { gameId: GameId; laps: readonly [LapMeta, LapMeta] }) {
  const distance = useRef<number | null>(null);
  const [telemetry, setTelemetry] = useState(false), [car, setCar] = useState(true), [ai, setAi] = useState(false);
  const [comparison] = useState(() => ({ ...session(lapB).comparison, lapA: laps[0], lapB: laps[1] }) as ComparisonData);
  return <SpectateSession gameId={gameId} comparison={comparison} active outline={null} segments={segments} distanceRef={distance} onDistanceChange={(value) => { distance.current = value; }}
    aiOpen={ai} onAiOpenChange={setAi} telemetryOpen={telemetry} onTelemetryOpenChange={setTelemetry} carPanelOpen={car} onCarPanelOpenChange={setCar} panelHeaderTarget={null} />;
}

function Single({ gameId, lap }: { gameId: GameId; lap: LapMeta }) {
  const [ai, setAi] = useState(false);
  const [replay] = useState(() => recording(1, gameId, lapA));
  return <SingleReplaySession gameId={gameId} lap={lap} replay={replay} segments={segments} trackLengthM={TRACK_LENGTH} outline={null} ai={() => null} aiOpen={ai} onAiOpenChange={setAi} panelHeaderTarget={null} />;
}

interface ReplayStoryProps { gameId?: GameId; compare?: boolean; renderer?: RendererOutcome }

function ReplayStory({ gameId = "fm-2023", compare = false }: ReplayStoryProps) {
  useStoryApi(() => ({
    fetch: ({ method }) => method === "PUT" ? Response.json({ ok: true }) : new Response(null, { status: 503 }),
  }));
  const [laps] = useState(() => [lapMeta(1, gameId, lapA), lapMeta(2, gameId, lapB)] as const);
  const [client] = useState(() => storyClient(gameId, laps));
  return (
    <QueryClientProvider client={client}>
      <GameRouteProvider value={gameId}>
        <LapReplayHostProvider>
          <div className="flex h-[720px] w-full flex-col bg-app-bg">{compare ? <Comparison gameId={gameId} laps={laps} /> : <Single gameId={gameId} lap={laps[0]} />}</div>
        </LapReplayHostProvider>
      </GameRouteProvider>
    </QueryClientProvider>
  );
}

/** The 3D scene's controls and messages with the input readouts below; the renderer itself is a stand-in, so the picture stays empty. */
const meta = {
  component: ReplayStory,
  parameters: { layout: "fullscreen" },
  beforeEach: ({ args }) => {
    localStorage.clear();
    return serveRenderer(args.renderer ?? "ready");
  },
} satisfies Meta<typeof ReplayStory>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SingleLap: Story = {
  args: {},
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Solid" }));
    await expect(canvas.getByRole("button", { name: "Hidden" })).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(canvas.getByRole("switch", { name: "Tire Info" }));
    await expect(canvas.getByRole("switch", { name: "Tire Info" })).toBeChecked();
    await expect(canvas.getByRole("region", { name: "Inputs" })).toBeVisible();
  },
};

export const TwoLaps: Story = {
  args: { compare: true },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("switch", { name: "Lock cars to same track position" }));
    await expect(canvas.getByRole("switch", { name: "Lock cars to same track position" })).not.toBeChecked();
    await expect(canvas.getByRole("region", { name: "Driver input comparison" })).toBeVisible();
    await expect(canvas.getByRole("heading", { name: /^A — .*Hard$/ })).toBeVisible();
  },
};

export const F1TwoLaps: Story = { args: { compare: true, gameId: "f1-2025" } };

export const IRacingUnknownTrack: Story = {
  args: { gameId: "iracing" },
  play: async ({ canvas }) => {
    const note = await canvas.findByRole("note");
    await expect(note).toHaveTextContent("Track placement unavailable");
    const overview = canvas.getByRole("region", { name: "Circuit overview" });
    await expect(note.getBoundingClientRect().left).toBeGreaterThanOrEqual(overview.getBoundingClientRect().right);
  },
};

export const RendererStarting: Story = { args: { renderer: "starting" } };

export const RendererFailed: Story = {
  args: { renderer: "failed" },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Scene unavailable: 3D renderer unavailable")).toBeVisible();
  },
};

export const MissingCarModel: Story = {
  args: { compare: true, renderer: "missing-car" },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("B: Car model unavailable")).toBeVisible();
  },
};
