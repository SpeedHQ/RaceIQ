import { expect, test } from "bun:test";
import { PerspectiveCamera } from "three";
import { SpectateSceneRuntime } from "../../ui/SpectateSceneRuntime";

test("resizing the scene keeps the drawn picture until the next frame can replace it", () => {
  const cleared: number[][] = [];
  const canvas = { clientHeight: 0, dataset: {} as Record<string, string> };
  let woken = 0;
  const camera = new PerspectiveCamera();
  const runtime: SpectateSceneRuntime = Object.assign(Object.create(SpectateSceneRuntime.prototype), {
    disposed: false, resizePending: false, pendingWidth: 1000, pendingHeight: 500, pixelRatio: 1,
    camera, canvas, renderer: { setDrawingBufferSize: (...size: number[]) => cleared.push(size) }, wake: () => { woken++; },
  });
  runtime.resize(800, 400, 1);
  expect(cleared).toEqual([]);
  expect(canvas.dataset.drawingBufferSize).toBeUndefined();
  expect(woken).toBe(1);
  expect(camera.aspect).toBe(2);
  runtime.resize(800, 400, 1);
  expect(woken).toBe(1);
});
