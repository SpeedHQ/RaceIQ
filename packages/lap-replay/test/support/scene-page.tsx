import { act, answerRequests, controlLabels, renderWithQueries, screen, testQueryClient, waitFor } from "@raceiq/test-dom";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import type { ReplayOpponentMetadata } from "@raceiq/lap-replay-contracts";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapExcursion, LapRacingLineComparison, PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { spyOn } from "bun:test";
import { fakeRenderers, startedRenderer } from "./fake-renderer";
import { replayView } from "./workspace-replay";
import { lapMeta, recording } from "./workspace-session";

const STATIONS = Array.from({ length: 13 }, (_, index) => index * 50);

function corner(index: number, brakeAt: number, confidence: "high" | "low") {
  return { index, segmentKey: null, brakeAt, apexAt: brakeAt + 60, fullThrottleAt: brakeAt + 90, entrySpeed: 50, apexSpeed: 25, apexLateral: 15, entryBraking: 14, confidence } as const;
}

/** The driver's own line round the fixture track, with corners at 160 m and 410 m. */
export const PERSONAL_LINE: Extract<PersonalRacingLine, { status: "ready" }> = {
  status: "ready",
  line: { points: STATIONS.map((x) => [x, 0]), distance: STATIONS, speed: STATIONS.map(() => 45), phase: STATIONS.map(() => "full"), length: 600 },
  corners: [corner(1, 100, "high"), corner(2, 350, "low")],
  envelope: { binWidth: 10, bins: [{ speed: 20, samples: 40, lateral: 15, lateralSource: "saturated", braking: 14, brakingSource: "saturated", drive: 6 }], topSpeed: 70 },
  generator: { limits: [{ speed: 20, lateral: 15, braking: 14, drive: 6 }], margin: 0.5, spacing: 5, frames: { used: 900, offTrack: 12 } },
  predictedLapTime: 11,
  basis: { lapIds: [1, 2, 3], lapSetHash: "three-laps", algorithmVersion: 1, computedAt: "2026-12-01T12:00:00Z" },
};

const yours = (index: number, timeDelta: number) => ({ index, brakeAt: 95, apexSpeed: 24, fullThrottleAt: 200, brakeDelta: -5, apexSpeedDelta: -1, fullThrottleDelta: 10, timeDelta, wheelsOut: 0 as const });
export function lapLine(excursions: LapExcursion[] = []): LapRacingLineComparison {
  return { status: "ready", basisLapSetHash: "three-laps", offset: { median: 0.4, p95: 1.2 }, distance: STATIONS, corners: [yours(1, 0.21), yours(2, 0.14)], excursions };
}

const GAME_LINE = STATIONS.map((x) => ({ x, z: 1 })), GENERATED_LINE = STATIONS.map((x) => ({ x, z: 2 }));
export const boundaries = (raceLineSource: "game" | "generated" | null) => ({
  leftEdge: STATIONS.map((x) => ({ x, z: -5 })), rightEdge: STATIONS.map((x) => ({ x, z: 5 })), centerLine: GAME_LINE, pitLane: null, curbs: null, coordSystem: "forza",
  raceLine: raceLineSource && GAME_LINE, raceLineSource, generatedRaceLine: raceLineSource && GENERATED_LINE,
});

const OPPONENT_LAP: ReplayOpponentMetadata = {
  kind: "opponent", id: "rival", reference: { kind: "opponent", playerLapId: 1, opponentLapId: "rival", sourceRevision: "1" }, trackId: "2", carId: "1", lapNumber: 3, lapTime: 12,
};

/** One lap in the real replay, with a fake renderer answering for the 3D scene. */
export async function openScene({ gameId = "ac-evo", line = PERSONAL_LINE, lap = lapLine(), track = boundaries("game"), opponent = false }: {
  gameId?: GameId; line?: PersonalRacingLine | (() => PersonalRacingLine); lap?: LapRacingLineComparison | (() => LapRacingLineComparison); track?: ReturnType<typeof boundaries> | null;
  /** Shows another driver's lap instead of the player's own. */
  opponent?: boolean;
} = {}) {
  const frames: FrameRequestCallback[] = [];
  spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => frames.push(callback));
  fakeRenderers();
  const frame = (now: number) => act(() => { for (const callback of frames.splice(0)) callback(now); });
  const read = <T,>(value: T | (() => T)) => typeof value === "function" ? (value as () => T)() : value;
  answerRequests({
    "GET /api/racing-line": () => Response.json(read(line)), "GET /api/laps/1/racing-line": () => Response.json(read(lap)),
    "PUT /api/settings/panel-layouts/replay-panel-width": { ok: true },
  });
  const client = testQueryClient();
  client.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);
  client.setQueryData(["track-boundaries", "2", gameId], track);
  const view = renderWithQueries(
    <ControlLabelsProvider labels={controlLabels}><GameRouteProvider value={gameId}>
      {replayView({ gameId, lap: opponent ? OPPONENT_LAP : lapMeta(1, { gameId }), replay: recording({ simulator: gameId, channels: { "motion.yaw": () => Math.PI / 2 } }) })}
    </GameRouteProvider></ControlLabelsProvider>, client);
  const renderer = await waitFor(() => {
    frame(performance.now());
    return startedRenderer();
  });
  let arrival = 0;
  return {
    ...view, client, renderer,
    /** Lets the camera finish its ride to the place that was chosen. */
    arrive: () => { arrival += 60_000; frame(performance.now() + arrival); },
    lineButton: () => document.querySelector<HTMLButtonElement>("[data-racing-line-mode]")!,
    lineMode: () => document.querySelector<HTMLElement>("[data-racing-line-mode]")!.dataset.racingLineMode,
    personalLine: () => renderer.received.findLast((message) => message.type === "personal-line")?.scene ?? null,
    openPage: (name: string) => view.user.click(screen.getByRole("button", { name })),
  };
}
