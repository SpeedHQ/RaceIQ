import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { CornerTarget, GeneratedLine, RacingLinePhase } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { Pt } from "../track-map-geometry";

const PHASE_COLOR: Record<RacingLinePhase, string> = {
  brake: "var(--status-danger)",
  corner: "var(--status-warning)",
  throttle: "var(--status-success)",
  full: "var(--status-success)",
};

function cssColor(variable: string): THREE.Color {
  const value = getComputedStyle(document.documentElement).getPropertyValue(variable).trim();
  return new THREE.Color(value || "#888888");
}

interface PhaseRun {
  color: THREE.Color;
  points: THREE.Vector3[];
}

/** Consecutive same-phase stretches of the suggested line, lifted above the road surface. */
function phaseRuns(line: GeneratedLine): PhaseRun[] {
  const runs: PhaseRun[] = [];
  let run: PhaseRun | null = null;
  for (let i = 0; i < line.points.length; i++) {
    const phase = line.phase[i]!;
    const point = new THREE.Vector3(line.points[i]![0], 0.05, line.points[i]![1]);
    const color = cssColor(PHASE_COLOR[phase]);
    if (!run || run.color.getHexString() !== color.getHexString()) {
      run = { color, points: [] };
      runs.push(run);
    }
    run.points.push(point);
  }
  return runs;
}

/** Line point at `distance` metres along the suggested line (wrapping past its length). */
function pointAtDistance(line: GeneratedLine, distance: number): { x: number; z: number } | null {
  const wrapped = ((distance % line.length) + line.length) % line.length;
  let low = 0;
  let high = line.distance.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (line.distance[mid]! <= wrapped) low = mid;
    else high = mid - 1;
  }
  const [x, z] = line.points[low]!;
  return { x, z };
}

/** The road between the track's edges as a flat ribbon, each edge drawn as a line. */
function roadRibbon(edges: { left: Pt[]; right: Pt[] }): THREE.Group | null {
  const count = Math.min(edges.left.length, edges.right.length);
  if (count < 2) return null;
  const positions = new Float32Array(count * 6);
  for (let i = 0; i < count; i++) {
    positions.set([edges.left[i]!.x, 0, edges.left[i]!.z, edges.right[i]!.x, 0, edges.right[i]!.z], i * 6);
  }
  const indices: number[] = [];
  for (let i = 0; i + 1 < count; i++) indices.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
  const surface = new THREE.BufferGeometry();
  surface.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  surface.setIndex(indices);
  surface.computeVertexNormals();
  const group = new THREE.Group();
  group.add(new THREE.Mesh(surface, new THREE.MeshLambertMaterial({ color: 0x3a3f4a, side: THREE.DoubleSide })));
  const edgeMaterial = new THREE.LineBasicMaterial({ color: 0x8a8f99 });
  for (const edge of [edges.left, edges.right]) {
    const geometry = new THREE.BufferGeometry().setFromPoints(edge.map((point) => new THREE.Vector3(point.x, 0.02, point.z)));
    group.add(new THREE.Line(geometry, edgeMaterial));
  }
  return group;
}

/** Small spheres at each corner's brake / apex / full-throttle points on the suggested line. */
function cornerMarkers(line: GeneratedLine, targets: readonly CornerTarget[]): THREE.Group {
  const group = new THREE.Group();
  for (const target of targets) {
    const markers: { at: number; color: string }[] = [
      { at: target.brakeAt, color: "var(--status-danger)" },
      { at: target.apexAt, color: "var(--status-warning)" },
      { at: target.fullThrottleAt, color: "var(--status-success)" },
    ];
    for (const marker of markers) {
      const point = pointAtDistance(line, marker.at);
      if (!point) continue;
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(1.2, 10, 8), new THREE.MeshBasicMaterial({ color: cssColor(marker.color) }));
      mesh.position.set(point.x, 0.3, point.z);
      group.add(mesh);
    }
  }
  return group;
}

/** Aim the camera down at the suggested line from above and behind its middle. */
function frameLine(camera: THREE.PerspectiveCamera, controls: OrbitControls, line: GeneratedLine) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of line.points) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const extent = Math.max(maxX - minX, maxZ - minZ, 200);
  controls.target.set(cx, 0, cz);
  camera.position.set(cx, extent * 0.9, cz + extent * 0.9);
  controls.update();
}

interface Coaching3DSceneProps {
  /** Track edges in world x/z; the road ribbon between them is the ground. */
  edges: { left: Pt[]; right: Pt[] } | null;
  /** Generated suggested line: thin phase-colored underlay plus corner markers. */
  line: GeneratedLine;
  /** Primary lap's driven path in world x/z, drawn on top. */
  primaryPath: readonly { x: number; z: number }[] | null;
  corners: readonly CornerTarget[];
  /** Position on the primary lap controlled by the coaching chart cursor. */
  cursorPoint?: { x: number; z: number } | null;
}

/** Orbitable, zoomable 3D coaching map: road ribbon, suggested line underlay, primary lap path. Drag to orbit, scroll to zoom, right-drag to pan. */
export function Coaching3DScene({ edges, line, primaryPath, corners, cursorPoint = null }: Coaching3DSceneProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const cursorMarker = useRef<THREE.Group | null>(null);
  const invalidateRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x111418);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x555a66, 2));
    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(300, 600, 200);
    scene.add(sun);

    const camera = new THREE.PerspectiveCamera(50, 1, 1, 20000);
    const renderer = new THREE.WebGLRenderer({ canvas: element, antialias: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    const controls = new OrbitControls(camera, element);
    controls.enableDamping = false;
    controls.maxPolarAngle = Math.PI / 2 - 0.02;

    for (const run of phaseRuns(line)) {
      if (run.points.length < 2) continue;
      scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(run.points), new THREE.LineBasicMaterial({ color: run.color })));
    }
    if (primaryPath && primaryPath.length > 1) {
      const points = primaryPath.map((point) => new THREE.Vector3(point.x, 0.08, point.z));
      scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color: cssColor("var(--app-accent)") })));
    }
    const ribbon = edges ? roadRibbon(edges) : null;
    if (ribbon) scene.add(ribbon);
    scene.add(cornerMarkers(line, corners));
    const marker = new THREE.Group();
    marker.add(new THREE.Mesh(new THREE.SphereGeometry(3, 12, 10), new THREE.MeshBasicMaterial({ color: cssColor("var(--app-accent)") })));
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.8, 36, 8), new THREE.MeshBasicMaterial({ color: cssColor("var(--app-accent)"), transparent: true, opacity: 0.55 }));
    beam.position.y = 18;
    marker.add(beam);
    marker.visible = false;
    scene.add(marker);
    cursorMarker.current = marker;

    frameLine(camera, controls, line);

    let frame = 0;
    const draw = () => {
      frame = 0;
      renderer.render(scene, camera);
    };
    const invalidate = () => { if (!frame) frame = requestAnimationFrame(draw); };
    invalidateRef.current = invalidate;
    controls.addEventListener("change", invalidate);

    const resize = () => {
      const { clientWidth: width, clientHeight: height } = element;
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      invalidate();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      controls.dispose();
      cursorMarker.current = null;
      invalidateRef.current = null;
      scene.traverse((object) => {
        if (object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Points) {
          object.geometry.dispose();
          const material = object.material;
          (Array.isArray(material) ? material : [material]).forEach((entry) => entry.dispose());
        }
      });
      renderer.dispose();
    };
  }, [edges, line, primaryPath, corners]);

  useEffect(() => {
    const marker = cursorMarker.current;
    if (!marker) return;
    if (cursorPoint) {
      marker.position.set(cursorPoint.x, 0.2, cursorPoint.z);
      marker.visible = true;
    } else {
      marker.visible = false;
    }
    invalidateRef.current?.();
  }, [cursorPoint]);

  return (
    <div className="relative aspect-[1.1/1] w-full overflow-hidden rounded bg-app-surface-alt" data-testid="coaching-3d-scene">
      <canvas ref={canvas} className="absolute inset-0 h-full w-full touch-none" />
    </div>
  );
}
