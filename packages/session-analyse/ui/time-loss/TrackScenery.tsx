import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { openInstalledTrack, type InstalledTrackState } from "@raceiq/scene-3d/rendering/installed-track";
import { venueSource } from "@raceiq/scene-3d/rendering/venue-source";
import type { VenueRequest } from "@raceiq/scene-3d/rendering/venue-stream";

/** World rectangle seen from straight above, x to the right and z down. */
interface TrackView {
  x: number;
  z: number;
  width: number;
  height: number;
}

const HEIGHT = 5000;

/** The installed game's track from above, behind a track map. Draws nothing when the game or track is not installed. */
export function TrackScenery({ gameId, trackId, view, request, transition, className }: {
  gameId: string;
  trackId: string | undefined;
  view: TrackView;
  request: VenueRequest;
  /** CSS timing the map in front uses to move between views. */
  transition: string;
  className?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const wanted = useRef(view);
  const move = useRef<() => void>(undefined);
  const [state, setState] = useState<InstalledTrackState>("loading");

  useEffect(() => {
    const element = canvas.current;
    const source = venueSource(gameId, trackId);
    if (!element || !source) return;
    const camera = new THREE.OrthographicCamera();
    camera.up.set(0, 0, -1);
    camera.near = 1;
    camera.far = HEIGHT * 2;
    let drawn = wanted.current;
    const settle = () => {
      drawn = wanted.current;
      element.style.transition = "none";
      element.style.transform = "none";
    };
    const track = openInstalledTrack(element, source, {
      camera, request, style: "wireframe",
      onState: (next) => setState((current) => (current === "ready" && next === "loading" ? current : next)), resize: settle,
      frame(stream) {
        camera.left = -drawn.width / 2;
        camera.right = drawn.width / 2;
        camera.top = drawn.height / 2;
        camera.bottom = -drawn.height / 2;
        camera.position.set(drawn.x, HEIGHT, drawn.z);
        camera.lookAt(drawn.x, 0, drawn.z);
        camera.updateProjectionMatrix();
        stream.update(drawn.x, drawn.z, true, camera);
      },
    });
    const arrive = () => {
      settle();
      track.draw();
    };
    // Slides the drawn picture with the map, then draws the new view sharp.
    move.current = () => {
      const to = wanted.current;
      const scale = drawn.width / to.width;
      if (scale === 1 && drawn.x === to.x && drawn.z === to.z) return arrive();
      const { clientWidth, clientHeight } = element;
      element.style.transition = `transform ${transition}`;
      element.style.transform = `translate(${((drawn.x - to.x) / to.width) * clientWidth}px, ${((drawn.z - to.z) / to.height) * clientHeight}px) scale(${scale})`;
    };
    element.addEventListener("transitionend", arrive);
    return () => {
      element.removeEventListener("transitionend", arrive);
      move.current = undefined;
      track.dispose();
    };
  }, [gameId, trackId, request, transition]);

  useEffect(() => {
    wanted.current = view;
    move.current?.();
  }, [view]);

  return <canvas ref={canvas} aria-hidden data-testid="track-scenery" data-state={state} className={className} style={{ visibility: state === "ready" ? "visible" : "hidden" }} />;
}
