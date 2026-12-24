import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { WebGPURenderer } from "three/webgpu";
import { loadVenue, streamVenue, VenueHttpError, type VenueStream } from "@raceiq/scene-3d/rendering/venue-stream";

export type FreeRoamSceneState = "loading" | "ready" | "not-found" | "unavailable" | "error";

type RoadEdge = readonly { x: number; y: number; z: number }[];

export interface FreeRoamRouteSceneProps {
  map: string;
  kind: "time-attack" | "sprint-race";
  routeId: string;
  /** The route's driving path in world `x`/`z`; the camera frames it. */
  points: readonly { x: number; z: number }[];
  /** The route's road edges in world `x`/`y`/`z`, one per path point; drawn when the game's scenery cannot be. */
  leftEdge: RoadEdge;
  rightEdge: RoadEdge;
  /** Status text per non-ready state, translated by the host. */
  labels: Readonly<Record<Exclude<FreeRoamSceneState, "ready">, string>>;
}

const SCENE_API = "/api/replay/evo-scene";

function failure(error: unknown): FreeRoamSceneState {
  if (error instanceof VenueHttpError) return error.status === 404 ? "not-found" : error.status === 503 ? "unavailable" : "error";
  return "error";
}

/** The road between the route's edges as a flat-shaded ribbon, with each edge drawn as a line. */
function roadRibbon(leftEdge: RoadEdge, rightEdge: RoadEdge): THREE.Group {
  const count = Math.min(leftEdge.length, rightEdge.length);
  const positions = new Float32Array(count * 6);
  for (let i = 0; i < count; i++) {
    const left = leftEdge[i]!, right = rightEdge[i]!;
    positions.set([left.x, left.y, left.z, right.x, right.y, right.z], i * 6);
  }
  const indices: number[] = [];
  for (let i = 0; i + 1 < count; i++) indices.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
  const surface = new THREE.BufferGeometry();
  surface.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  surface.setIndex(indices);
  surface.computeVertexNormals();
  const group = new THREE.Group();
  group.add(new THREE.Mesh(surface, new THREE.MeshLambertMaterial({ color: 0x4b5563, side: THREE.DoubleSide })));
  const edgeMaterial = new THREE.LineBasicMaterial({ color: 0xffffff });
  for (const edge of [leftEdge, rightEdge]) {
    // Lift the line a little so the ribbon does not hide it.
    group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(edge.map(({ x, y, z }) => new THREE.Vector3(x, y + 0.05, z))), edgeMaterial));
  }
  return group;
}

/**
 * The game's own scenery around one free-roam route: roads, bridges, buildings and props within reach of the
 * route's path, streamed from the installed game. Without the game's scenery, the route's road edges are drawn
 * instead. Drag to orbit, scroll to zoom, right-drag to pan.
 */
export function FreeRoamRouteScene({ map, kind, routeId, points, leftEdge, rightEdge, labels }: FreeRoamRouteSceneProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<FreeRoamSceneState>("loading");
  const [roadEdges, setRoadEdges] = useState(false);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const abort = new AbortController();
    const { signal } = abort;
    setState("loading");
    setRoadEdges(false);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x9bb8d3);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x6b6b5a, 2));
    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(300, 600, 200);
    scene.add(sun);

    const camera = new THREE.PerspectiveCamera(50, 1, 1, 20000);
    const renderer = new WebGPURenderer({ canvas: element, antialias: true });
    const controls = new OrbitControls(camera, element);
    controls.enableDamping = false;
    controls.maxPolarAngle = Math.PI / 2 - 0.02;
    let stream: VenueStream | undefined;
    let ribbon: THREE.Group | undefined;
    let initialized = false;
    let ready = false;
    let frame = 0;

    const draw = () => {
      frame = 0;
      if (!ready) return;
      stream?.update(controls.target.x, controls.target.z, true, camera);
      renderer.render(scene, camera);
    };
    const invalidate = () => { if (!frame) frame = requestAnimationFrame(draw); };
    controls.addEventListener("change", invalidate);

    const resize = () => {
      const { clientWidth: width, clientHeight: height } = element;
      if (!width || !height) return;
      renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      invalidate();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);

    /** Aim the camera down at the route's path from above and behind its middle, at ground height `groundY`. */
    const frameRoute = (groundY: number) => {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const { x, z } of points) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      }
      const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
      const extent = Math.max(maxX - minX, maxZ - minZ, 200);
      controls.target.set(cx, groundY, cz);
      camera.position.set(cx, groundY + extent * 0.9, cz + extent * 0.9);
      controls.update();
    };

    void (async () => {
      try {
        await renderer.init();
        initialized = true;
        signal.throwIfAborted();
        const query = new URLSearchParams({ map, kind, routeId });
        const venue = await loadVenue(`${SCENE_API}/free-roam-venue?${query}`, signal);
        const resourceBase = venue.resourceBase;
        if (!resourceBase?.startsWith(`${SCENE_API}/resources/`)) throw new Error("Invalid scene resource base");

        // The route has no elevation; the road meshes near it say how high the ground is.
        frameRoute((venue.roadBounds[1] + venue.roadBounds[4]) / 2);
        stream = streamVenue(scene, venue, {
          resourceBase,
          invalidate,
          onProgress: ({ state: progress }) => {
            if (signal.aborted) return;
            if (progress === "error") setState("error");
            else if (progress === "ready") setState("ready");
            invalidate();
          },
        });
        ready = true;
        resize();
        invalidate();
      } catch (error) {
        if (signal.aborted) return;
        setState(failure(error));
        if (!initialized || !leftEdge.length) return;
        ribbon = roadRibbon(leftEdge, rightEdge);
        scene.add(ribbon);
        setRoadEdges(true);
        let height = 0;
        for (const { y } of leftEdge) height += y;
        frameRoute(height / leftEdge.length);
        ready = true;
        resize();
        invalidate();
      }
    })();

    return () => {
      abort.abort();
      cancelAnimationFrame(frame);
      observer.disconnect();
      controls.dispose();
      stream?.dispose();
      ribbon?.traverse((object) => {
        if (!(object instanceof THREE.Mesh || object instanceof THREE.Line)) return;
        object.geometry.dispose();
        (object.material as THREE.Material).dispose();
      });
      renderer.dispose();
    };
  }, [map, kind, routeId, points, leftEdge, rightEdge]);

  return (
    <div className="relative h-full min-h-[24rem] w-full overflow-hidden rounded bg-app-surface-alt" data-free-roam-scene-state={state} data-free-roam-road-edges={roadEdges ? "true" : undefined}>
      <canvas ref={canvas} className="absolute inset-0 h-full w-full touch-none" />
      {state !== "ready" && (
        <div role="status" className="pointer-events-none absolute bottom-3 left-3 rounded bg-app-surface px-3 py-1.5 text-app-label text-app-text-secondary">
          {labels[state]}
        </div>
      )}
    </div>
  );
}
