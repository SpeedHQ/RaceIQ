import { act, fireEvent, renderWithQueries, screen, testQueryClient, waitFor } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { ControlLabelsProvider, type ControlLabels } from "@raceiq/client-ui/control-labels";
import { registerGame } from "@raceiq/shared/games/registry";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import type { ComponentProps } from "react";
import { DevLiveEngineerReplay } from "../../../ui/dev/DevLiveEngineerReplay";
import { opponentReplay, opponentSessions } from "../../support/opponent-replay";

type StandingsProps = ComponentProps<ComponentProps<typeof DevLiveEngineerReplay>["AccOpponentStandings"]>;

registerGame({ id: "acc", displayName: "Assetto Corsa Competizione" } as Parameters<typeof registerGame>[0]);
registerGame({ id: "f1-2025", displayName: "F1 2025" } as Parameters<typeof registerGame>[0]);

const controlLabels = new Proxy({}, { get: (_labels, name) => () => String(name) }) as ControlLabels;

let answer: (url: URL, init?: RequestInit) => Response | Promise<Response>;
let standings: StandingsProps | null;

class ReplayAudio extends EventTarget {
  static played = 0;
  static paused = 0;
  volume = 1;
  play() { ReplayAudio.played += 1; return Promise.resolve(); }
  pause() { ReplayAudio.paused += 1; }
}

const audioCounts = () => ({ played: ReplayAudio.played, paused: ReplayAudio.paused });

beforeEach(() => {
  standings = null;
  ReplayAudio.played = 0;
  ReplayAudio.paused = 0;
  spyOn(globalThis, "Audio").mockImplementation(ReplayAudio as never);
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/sessions") return Response.json(opponentSessions);
    if (url.pathname === "/api/dev/live-engineer/catalog") return Response.json({ clips: [], fullLines: [] });
    return answer(url, init);
  }, { preconnect: fetch.preconnect }));
});

afterEach(() => mock.restore());

function Standings(props: StandingsProps) {
  standings = props;
  return <output>{props.opponentSource?.reasonCode}</output>;
}
const Nothing = () => null;

async function openReplay() {
  const root = createRootRoute();
  const page = createRoute({
    getParentRoute: () => root, path: "/dev/speech/engineer-replay", validateSearch: (search: Record<string, unknown>) => search,
    component: () => <DevLiveEngineerReplay AnalyseTrackMap={Nothing} AnalyseDataContent={Nothing} F1CarDamageSection={Nothing} AccOpponentStandings={Standings} />,
  });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ["/dev/speech/engineer-replay?gameId=acc&sessionId=91001"] }),
  });
  await router.load();
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, { ...DEFAULT_DISPLAY_SETTINGS, radioStaticEnabled: false });
  return renderWithQueries(<ControlLabelsProvider labels={controlLabels}><RouterProvider router={router as never} /></ControlLabelsProvider>, queryClient);
}

function seek(frame: number) {
  fireEvent.change(screen.getByRole("slider", { name: "Replay frame" }), { target: { value: String(frame) } });
}

test("ACC standings follow the replayed frame through every loss of the opponent source", async () => {
  answer = () => Response.json(opponentReplay());
  await openReplay();
  await waitFor(() => expect(standings).not.toBeNull());
  expect(standings!.playerCarIndex).toBe(108);
  expect(standings!.competitors.map(({ position }) => position).toSorted((a, b) => a! - b!)).toEqual(Array.from({ length: 12 }, (_, index) => index + 1));
  const seen = [standings!.opponentSource!.state];
  for (const frame of [1, 2, 3, 4]) {
    seek(frame);
    seen.push(standings!.opponentSource!.state);
    expect(screen.getByRole("heading", { name: "Engineer Replay" })).toBeDefined();
  }
  expect(seen).toEqual(["available", "unavailable", "stale", "malformed", "available"]);
});

test("the page leaves room for the timeline that stays over its last row", async () => {
  answer = () => Response.json(opponentReplay());
  spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ height: 240 } as DOMRect);
  await openReplay();
  await waitFor(() => expect(screen.getByRole("main").style.paddingBottom).toBe("256px"));
});

for (const [selection, picker, option] of [["session", "Session", /Car 91002/], ["game", "Game", /F1/]] as const) {
  test(`a replay that arrives late cannot replace the newly chosen ${selection}`, async () => {
    const late = Promise.withResolvers<void>();
    const requested: string[] = [];
    answer = async (url) => {
      const id = url.searchParams.get("sessionId")!;
      requested.push(id);
      if (id !== "91001") return Response.json(opponentReplay(Number(id)));
      await late.promise;
      const old = opponentReplay();
      return Response.json({ ...old, frames: old.frames.map((frame) => ({ ...frame, opponentSource: { source: "acc-broadcast", state: "malformed", reasonCode: "old-response" } })) });
    };
    const { user } = await openReplay();
    await waitFor(() => expect(requested).toEqual(["91001"]));
    await user.click(screen.getByRole("combobox", { name: picker }));
    await user.click(await screen.findByRole("option", { name: option }));
    if (selection === "session") await screen.findByText("ready");
    await act(async () => {
      late.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByText("old-response")).toBeNull();
    if (selection === "session") expect(screen.getByText("ready")).toBeDefined();
    else expect(standings).toBeNull();
  });
}

test("muting cancels a callout still being made and stops one that plays, as does leaving the page", async () => {
  const pending: AbortSignal[] = [];
  let answersRender = false;
  answer = (url, init) => {
    if (url.pathname === "/api/dev/live-engineer/session-replay") return Response.json(opponentReplay());
    if (answersRender) return new Response("wav", { headers: { "content-type": "audio/wav" } });
    pending.push(init!.signal!);
    return new Promise((_resolve, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason)));
  };
  const { user, unmount } = await openReplay();
  const playSegments = await screen.findByRole("button", { name: "Play segments" });
  const playFullLine = screen.getByRole("button", { name: "Play full-line" });
  for (const [index, play] of [playSegments, playFullLine].entries()) {
    await user.click(play);
    expect(pending[index]!.aborted).toBe(false);
    await user.click(screen.getByRole("button", { name: /^(Auto audio|Audio muted)$/ }));
    expect(pending[index]!.aborted).toBe(true);
  }
  expect(audioCounts()).toEqual({ played: 0, paused: 0 });

  answersRender = true;
  await user.click(playSegments);
  await waitFor(() => expect(audioCounts()).toEqual({ played: 1, paused: 0 }));
  await user.click(screen.getByRole("button", { name: "Auto audio" }));
  expect(audioCounts()).toEqual({ played: 1, paused: 1 });
  await user.click(playFullLine);
  await waitFor(() => expect(audioCounts()).toEqual({ played: 2, paused: 1 }));
  unmount();
  expect(audioCounts()).toEqual({ played: 2, paused: 2 });
});
