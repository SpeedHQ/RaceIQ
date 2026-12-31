import { answerRequests, controlLabels, fireEvent, renderWithQueries, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { CornerTarget } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { useState } from "react";
import { WebGPURenderer } from "three/webgpu";
import { buildCoachingModel } from "../../ui/coaching/coaching-model";
import { Coaching3DScene } from "../../ui/review/track-focus/Coaching3DScene";

initGameAdapters();
afterEach(() => { mock.restore(); });

const LENGTH = 1200;
const at = (distance: number, radius = LENGTH / (2 * Math.PI)) => ({ x: radius * Math.cos((distance / LENGTH) * 2 * Math.PI), z: radius * Math.sin((distance / LENGTH) * 2 * Math.PI) });
const distance = Array.from({ length: 240 }, (_, i) => i * 5);
const corner = (index: number, brakeAt: number): CornerTarget =>
  ({ index, segmentKey: null, brakeAt, apexAt: brakeAt + 60, fullThrottleAt: brakeAt + 110, entrySpeed: 60, apexSpeed: 30, apexLateral: 15, entryBraking: 15 });
const corners = [corner(1, 200), corner(2, 700)];
const racingLine = {
  status: "ready" as const, corners,
  line: { points: distance.map((d): [number, number] => [at(d).x, at(d).z]), distance, speed: distance.map(() => 40), phase: distance.map(() => "full" as const), length: LENGTH },
  envelope: { binWidth: 5, bins: [], topSpeed: 60 }, generator: { limits: [], margin: 1, spacing: 5, frames: { used: 1, offTrack: 0 } }, predictedLapTime: 30,
  basis: { lapIds: [1], lapSetHash: "hash", algorithmVersion: 1, computedAt: "2026-12-01T12:00:00Z" },
};
const boundaries = { left: distance.map((d) => at(d, 185)), right: distance.map((d) => at(d, 197)) };
const model = buildCoachingModel(corners, null, LENGTH);

function renderScene(onExit = () => {}) {
  answerRequests({});
  function Page() {
    const [selected, setSelected] = useState(0);
    return (
      <>
        <button type="button" onClick={() => setSelected(1)}>Next corner</button>
        <Coaching3DScene gameId="fm-2023" trackId="2" carId="1" lapId={1} racingLine={racingLine} boundaries={boundaries} model={model}
          selectedCorner={selected} onSelectCorner={setSelected} onExit={onExit} habits={<p>Habit cards</p>} advice={<p>Corner advice</p>} />
      </>
    );
  }
  return renderWithQueries(<ControlLabelsProvider labels={controlLabels}><GameRouteProvider value="fm-2023"><Page /></GameRouteProvider></ControlLabelsProvider>);
}

/** The simulated page has no graphics device; everything around the renderer is real. */
function fakeRenderer() {
  return {
    init: spyOn(WebGPURenderer.prototype, "init").mockImplementation(async function (this: WebGPURenderer) { return this; }),
    render: spyOn(WebGPURenderer.prototype, "render").mockImplementation(() => {}),
    dispose: spyOn(WebGPURenderer.prototype, "dispose").mockImplementation(async () => {}),
  };
}

test("without WebGL the scene says so, keeps the coaching, and leads back to 2D", async () => {
  spyOn(WebGPURenderer.prototype, "init").mockRejectedValue(new Error("WebGL2 not available"));
  const onExit = mock(() => {});
  const { user } = renderScene(onExit);
  expect((await screen.findByRole("alert")).textContent).toContain(m.coaching_3d_unavailable());
  expect(screen.getByText("Habit cards")).toBeTruthy();
  expect(screen.getByText("Corner advice")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: m.coaching_3d_back() }));
  expect(onExit).toHaveBeenCalledTimes(1);
});

test("a lost graphics context leads to the same message", async () => {
  const { init, dispose } = fakeRenderer();
  renderScene();
  await waitFor(() => expect(init).toHaveBeenCalled());
  fireEvent(screen.getByRole("img", { name: m.coaching_3d_canvas() }), new Event("webglcontextlost"));
  expect((await screen.findByRole("alert")).textContent).toContain(m.coaching_3d_unavailable());
  expect(dispose).toHaveBeenCalledTimes(1);
});

test("one renderer serves every corner and camera, rests while nothing moves, and is released with the page", async () => {
  spyOn(console, "warn").mockImplementation(() => {});
  spyOn(HTMLCanvasElement.prototype, "clientWidth", "get").mockReturnValue(1000);
  spyOn(HTMLCanvasElement.prototype, "clientHeight", "get").mockReturnValue(600);
  const { init, render, dispose } = fakeRenderer();
  const { user, unmount } = renderScene();
  await waitFor(() => expect(render).toHaveBeenCalled());
  await user.click(screen.getByRole("button", { name: "Next corner" }));
  await screen.findByText("T2");
  await user.click(screen.getByRole("button", { name: m.review_whole_lap() }));
  await user.click(await screen.findByRole("button", { name: /^T1/, hidden: true }));
  await user.click(screen.getByRole("button", { name: m.coaching_3d_camera_drive() }));
  await screen.findByText("T1");
  expect(init).toHaveBeenCalledTimes(1);

  await Bun.sleep(150);
  const drawn = render.mock.calls.length;
  await Bun.sleep(150);
  expect(render.mock.calls.length).toBe(drawn);

  unmount();
  expect(dispose).toHaveBeenCalledTimes(1);
});
