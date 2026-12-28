import { act } from "@raceiq/test-dom";
import { spyOn } from "bun:test";
import type { SpectateSceneReply, SpectateSceneRequest } from "../../ui/spectate-scene-worker-protocol";

type FakeRenderer = ReturnType<typeof createRenderer>;

let started: FakeRenderer | undefined;

function createRenderer() {
  const received: SpectateSceneRequest[] = [];
  const renderer = {
    received,
    onmessage: null as ((event: { data: SpectateSceneReply }) => void) | null,
    postMessage(message: SpectateSceneRequest) { received.push(message); },
    terminate() {},
    addEventListener() {},
    reply(data: SpectateSceneReply): void { act(() => renderer.onmessage!({ data })); },
    drawn(): void {
      renderer.reply({ type: "dataset", changed: { sceneRendered: "true", sideAState: "ready", sideBState: "ready" } });
      renderer.reply({ type: "ready", ready: true });
    },
    sceneryRequest: () => received.findLast((message) => message.type === "start-scenery"),
  };
  return renderer;
}

/** Stands in for the thread that draws the scene; the test answers as the renderer. */
export function fakeRenderers() {
  started = undefined;
  spyOn(globalThis, "Worker").mockImplementation(function () { return started = createRenderer(); } as never);
  HTMLCanvasElement.prototype.transferControlToOffscreen = () => ({}) as OffscreenCanvas;
}

/** The renderer the scene started last; throws while there is none, so `waitFor` can wait for it. */
export function startedRenderer(): FakeRenderer {
  if (!started) throw new Error("The scene has not started");
  return started;
}
