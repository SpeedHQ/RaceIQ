import * as THREE from "three";
import { SceneRuntime } from "@raceiq/scene-3d/wireframe/SceneRuntime";
import { attachReplay } from "./evo-indy-replay";
import { loadVenue, streamVenue } from "@raceiq/scene-3d/rendering/evo-venue-stream";

const movementKeys: Readonly<Record<string, true>> = { KeyW: true, KeyA: true, KeyS: true, KeyD: true };
const status = document.querySelector<HTMLElement>("#status")!;

function showError(error: unknown) {
  status.textContent = `Cannot render: ${error instanceof Error ? error.message : String(error)}`;
}

function frameRoad({ camera, controls }: SceneRuntime, bounds: THREE.Box3, start?: [number, number, number]) {
  if (start) controls.target.fromArray(start);
  else bounds.getCenter(controls.target);
  // Start near the recorded car, not high enough to demand the entire venue at launch.
  camera.position.set(16, 50, 28).add(controls.target);
  controls.update();
}

function enableNavigation(runtime: SceneRuntime) {
  const { camera, controls, canvas } = runtime;
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  const held = new Set<string>();
  const forward = new THREE.Vector3();
  const delta = new THREE.Vector3();
  let strafe = 0, advance = 0, raf = 0, lastStep = 0;
  let framePending = false;
  const frameComplete = () => { framePending = false; };

  function move(now: number) {
    const seconds = Math.max(0, now - lastStep) / 1000;
    lastStep = Math.max(lastStep, now);
    forward.subVectors(controls.target, camera.position);
    const speed = THREE.MathUtils.clamp(0.55 * forward.length(), 12, 300);
    forward.setY(0).normalize();
    delta.set(forward.x * advance - forward.z * strafe, 0, forward.z * advance + forward.x * strafe);
    delta.multiplyScalar(seconds * speed);
    camera.position.add(delta);
    controls.target.add(delta);
    controls.update();
    if (!framePending) {
      framePending = true;
      void runtime.requestFrame().then(frameComplete, frameComplete);
    }
    raf = requestAnimationFrame(move);
  }

  function updateInput() {
    strafe = Number(held.has("KeyD")) - Number(held.has("KeyA"));
    advance = Number(held.has("KeyW")) - Number(held.has("KeyS"));
    if (strafe && advance) {
      strafe *= Math.SQRT1_2;
      advance *= Math.SQRT1_2;
    }
    if (strafe || advance) {
      if (!raf) {
        lastStep = performance.now();
        raf = requestAnimationFrame(move);
      }
    } else if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  }

  function clearKeys() {
    held.clear();
    updateInput();
  }

  window.addEventListener("keydown", event => {
    const { code, target } = event;
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        (target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select")))) {
      clearKeys();
      return;
    }
    if (document.hidden || !Object.hasOwn(movementKeys, code) || (event.repeat && !held.has(code))) return;
    event.preventDefault();
    if (!held.has(code)) {
      held.add(code);
      updateInput();
    }
  }, options);
  window.addEventListener("keyup", event => {
    if (held.delete(event.code)) updateInput();
  }, options);
  window.addEventListener("blur", clearKeys, options);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearKeys();
  }, options);

  const coordinates = ({ x, y, z }: THREE.Vector3) => `${x.toFixed(2)} ${y.toFixed(2)} ${z.toFixed(2)}`;
  const reportCamera = () => {
    canvas.dataset.cameraPosition = coordinates(camera.position);
    canvas.dataset.orbitTarget = coordinates(controls.target);
  };
  controls.addEventListener("change", reportCamera);
  reportCamera();
  return () => {
    listeners.abort();
    clearKeys();
    controls.removeEventListener("change", reportCamera);
  };
}

async function show() {
  const lifetime = new AbortController();
  let stopNavigation: (() => void) | undefined;
  let stopStreaming: (() => void) | undefined;
  function stop() {
    lifetime.abort();
    stopNavigation?.();
    stopStreaming?.();
    stopNavigation = stopStreaming = undefined;
  }
  const runtime = new SceneRuntime(document.querySelector("main")!, error => {
    stop();
    runtime.canvas.dataset.streamState = "error";
    showError(error);
  }, { background: 0x303b43, fov: 45, fpsElement: document.querySelector<HTMLElement>("#fps") });
  const { canvas } = runtime;
  canvas.dataset.streamState = "loading";
  canvas.dataset.streamCells = "";
  window.addEventListener("pagehide", function dispose(event) {
    if (event.persisted) return;
    window.removeEventListener("pagehide", dispose);
    stop();
    runtime.dispose();
  });

  await runtime.init();
  if (!canvas.dataset.rendererBackend || lifetime.signal.aborted) return;
  stopNavigation = enableNavigation(runtime);
  void attachReplay(runtime).catch(error => {
    if (!lifetime.signal.aborted) {
      document.querySelector("#replay")!.textContent = `Cannot load recording: ${error instanceof Error ? error.message : String(error)}`;
    }
  });
  try {
    const { signal } = lifetime;
    const venue = await loadVenue("/venue", signal);
    signal.throwIfAborted();
    const [minX, minY, minZ, maxX, maxY, maxZ] = venue.roadBounds;
    frameRoad(runtime, new THREE.Box3(new THREE.Vector3(minX, minY, minZ), new THREE.Vector3(maxX, maxY, maxZ)), venue.start);
    let framePending = false;
    const complete = () => { framePending = false; };
    const stream = streamVenue(runtime.scene, venue, {
      resourceBase: "",
      invalidate: () => {
        if (framePending) return;
        framePending = true;
        void runtime.requestFrame().then(complete, complete);
      },
      onProgress: ({ state, centerX, centerZ, resident, placements, triangles, error }) => {
        canvas.dataset.streamState = state;
        canvas.dataset.streamCenter = `${centerX},${centerZ}`;
        canvas.dataset.streamCells = resident.join(" ");
        status.textContent = `Original EVO Brands Hatch · ${error ?? (state === "loading" ? "streaming" : "ready")} · resident ${resident.length} of ${venue.cells.length} cells · ${placements.toLocaleString("en-US")} placements · ${triangles.toLocaleString("en-US")} triangles · Drag to orbit · Scroll to zoom · WASD to move`;
      },
    });
    const update = () => stream.update(runtime.controls.target.x, runtime.controls.target.z, false, runtime.camera);
    runtime.controls.addEventListener("change", update);
    stopStreaming = () => {
      runtime.controls.removeEventListener("change", update);
      stream.dispose();
      canvas.dataset.streamCells = "";
    };
    update();
  } catch (error) {
    if (!lifetime.signal.aborted) {
      canvas.dataset.streamState = "error";
      showError(error);
    }
  }
}
void show().catch(showError);
