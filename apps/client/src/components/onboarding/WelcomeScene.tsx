import { DEMO_CAR } from "@raceiq/client-platform/models/car-models";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import { DEFAULT_TOGGLES } from "@raceiq/scene-3d/wireframe-data";
import { forgetCarBodyModel } from "@raceiq/scene-3d/wireframe/CarBody";
import type { SceneRuntime, SceneSource } from "@raceiq/scene-3d/wireframe/SceneRuntime";
import { useQuery } from "@tanstack/react-query";
import { type RefObject, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CarWireframe } from "../CarWireframe";

interface DemoLap {
  hz: number;
  frames: SemanticAnalysisFrame[];
}

/** How far the car reaches from the point the camera looks at over one full circle, as a share of the window height. */
const REACH = { x: 0.6, up: 0.2, down: 0.44 };
const START = 0.3;
const MAX_STEP_SECONDS = 0.1;
const TOGGLES = { ...DEFAULT_TOGGLES, track: true, wheelInfo: false };
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function watchReducedMotion(onChange: () => void): () => void {
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}
const prefersReducedMotion = () => window.matchMedia(REDUCED_MOTION).matches;

function frameCar({ camera }: SceneRuntime, host: HTMLElement, area: HTMLElement): void {
  const width = host.clientWidth, height = host.clientHeight;
  const target = area.getBoundingClientRect(), origin = host.getBoundingClientRect();
  if (!width || !height || !target.width || !target.height) return;
  camera.zoom = Math.min(target.width / (2 * REACH.x * height), target.height / ((REACH.up + REACH.down) * height));
  const x = target.left - origin.left + target.width / 2;
  const y = target.top - origin.top + target.height / 2 + ((REACH.up - REACH.down) / 2) * camera.zoom * height;
  camera.setViewOffset(width, height, width / 2 - x, height / 2 - y, width, height);
}

function DemoDrive({ lap: { hz, frames }, area }: { lap: DemoLap; area: RefObject<HTMLElement | null> }) {
  const start = Math.floor(frames.length * START);
  const still = useSyncExternalStore(watchReducedMotion, prefersReducedMotion);
  const hostRef = useRef<HTMLDivElement>(null);
  const framesRef = useRef(frames);
  const cursorRef = useRef(start);
  const [seekGeneration, setSeekGeneration] = useState(0);
  const [runtime, setRuntime] = useState<SceneRuntime | null>(null);
  const [drawn, setDrawn] = useState(false);
  const source = useMemo<SceneSource>(
    () => ({ framesRef, cursorRef, playing: !still, playbackSpeed: 1, seekGeneration, recording: false }),
    [still, seekGeneration],
  );

  useEffect(() => {
    const host = hostRef.current, target = area.current;
    if (!runtime || !host || !target) return;
    // A scene that fails or closes rejects its frame; the page then stays plain black.
    const fit = () => {
      frameCar(runtime, host, target);
      runtime.requestFrame().then(() => setDrawn(true), () => {});
    };
    const sizes = new ResizeObserver(fit);
    sizes.observe(host);
    sizes.observe(target);
    fit();
    return () => sizes.disconnect();
  }, [runtime, area]);

  useEffect(() => {
    if (still) return;
    let animationFrame = 0, last = 0, position = cursorRef.current;
    const tick = (now: number) => {
      animationFrame = requestAnimationFrame(tick);
      if (last) position += Math.min(MAX_STEP_SECONDS, (now - last) / 1000) * hz;
      last = now;
      if (position >= frames.length) {
        position %= frames.length;
        setSeekGeneration((generation) => generation + 1);
      }
      cursorRef.current = Math.floor(position);
    };
    animationFrame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animationFrame);
  }, [still, hz, frames]);

  useEffect(() => () => forgetCarBodyModel(DEMO_CAR.modelPath), []);

  return (
    <div ref={hostRef} className={`absolute inset-0 motion-safe:transition-opacity motion-safe:duration-500 ${drawn ? "opacity-100" : "opacity-0"}`}>
      <CarWireframe
        gameId="fm-2023"
        frame={frames[0]}
        telemetry={frames}
        cursorIdx={start}
        source={source}
        onRuntime={setRuntime}
        carModel={DEMO_CAR}
        protectedDataEnabled={false}
        toggleOverrides={TOGGLES}
        minimal
        hideControls
        autoOrbit
        decorative
      />
    </div>
  );
}

/** The demo lap behind the welcome text. `area` marks where the car must stay. */
export function WelcomeScene({ area }: { area: RefObject<HTMLElement | null> }) {
  const { data: lap } = useQuery({
    queryKey: ["demo-lap"],
    queryFn: async ({ signal }): Promise<DemoLap> => {
      const response = await fetch("/demo-lap.json.gz", { signal });
      if (!response.ok) throw new Error(`Demo lap: ${response.status}`);
      return response.json();
    },
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    retry: false,
  });
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      {lap && lap.frames.length > 0 && <DemoDrive lap={lap} area={area} />}
    </div>
  );
}
