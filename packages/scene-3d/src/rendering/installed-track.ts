import * as THREE from "three";
import { WebGPURenderer } from "three/webgpu";
import { loadInstalledVenue, type VenueSource } from "./venue-source";
import { streamVenue, type VenueRequest, type VenueStream, type VenueStyle } from "./venue-stream";

export type InstalledTrackState = "loading" | "ready" | "missing";

export interface InstalledTrack {
  scene: THREE.Scene;
  /** Draws on the next frame. */
  invalidate(): void;
  /** Draws now. */
  draw(): void;
  dispose(): void;
}

/** Streams one track from the installed game into `canvas`, drawing only when something changed. */
export function openInstalledTrack(canvas: HTMLCanvasElement, source: VenueSource, { camera, style, request, frame, resize, onState }: {
  camera: THREE.Camera;
  style: VenueStyle;
  request: VenueRequest;
  /** Aims the camera and streams what it sees, before each draw. */
  frame: (stream: VenueStream) => void;
  resize: (width: number, height: number) => void;
  onState: (state: InstalledTrackState) => void;
}): InstalledTrack {
  const abort = new AbortController();
  const { signal } = abort;
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x6b6b5a, 2));
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  sun.position.set(300, 600, 200);
  scene.add(sun);
  const renderer = new WebGPURenderer({ canvas, antialias: true, alpha: true });
  let stream: VenueStream | undefined;
  let pending = 0;

  const draw = () => {
    cancelAnimationFrame(pending);
    pending = 0;
    if (!stream) return;
    frame(stream);
    renderer.render(scene, camera);
  };
  const invalidate = () => { if (!pending && !signal.aborted) pending = requestAnimationFrame(draw); };
  const observer = new ResizeObserver(() => {
    const { clientWidth, clientHeight } = canvas;
    if (!clientWidth || !clientHeight) return;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(clientWidth, clientHeight, false);
    resize(clientWidth, clientHeight);
    draw();
  });

  onState("loading");
  void (async () => {
    try {
      const { venue, resourceBase } = await loadInstalledVenue(source, signal, request);
      await renderer.init();
      signal.throwIfAborted();
      stream = streamVenue(scene, venue, {
        resourceBase, request, style, invalidate,
        onProgress: ({ state }) => {
          if (signal.aborted) return;
          if (state !== "error") onState(state);
          invalidate();
        },
      });
      observer.observe(canvas);
    } catch {
      if (!signal.aborted) onState("missing");
    }
  })();

  return {
    scene,
    invalidate,
    draw,
    dispose() {
      abort.abort();
      cancelAnimationFrame(pending);
      observer.disconnect();
      stream?.dispose();
      stream = undefined;
      renderer.dispose();
    },
  };
}
