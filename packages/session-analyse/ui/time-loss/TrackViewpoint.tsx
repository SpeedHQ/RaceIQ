import { type ReactNode, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { openInstalledTrack, type InstalledTrack, type InstalledTrackState } from "@raceiq/scene-3d/rendering/installed-track";
import { venueSky } from "@raceiq/scene-3d/rendering/venue-sky";
import { venueSource } from "@raceiq/scene-3d/rendering/venue-source";
import type { VenueRequest } from "@raceiq/scene-3d/rendering/venue-stream";

interface TrackPose {
  x: number;
  y: number;
  z: number;
  /** Direction of travel in world x/z. */
  dirX: number;
  dirZ: number;
}

const EYE_M = 1;
const LOOK_AHEAD_M = 40;

/** The installed game's track as the driver sees it from `pose`. Renders nothing when the game or track is not installed. */
export function TrackViewpoint({ gameId, trackId, pose, request, className, children }: {
  gameId: string;
  trackId: string | undefined;
  pose: TrackPose;
  request: VenueRequest;
  className?: string;
  children?: ReactNode;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const at = useRef(pose);
  const track = useRef<InstalledTrack>(undefined);
  const [state, setState] = useState<InstalledTrackState>("loading");
  const source = venueSource(gameId, trackId);
  const available = source != null && state !== "missing";

  useEffect(() => {
    const element = canvas.current;
    const wanted = venueSource(gameId, trackId);
    if (!element || !wanted) return;
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 6000);
    const opened = openInstalledTrack(element, wanted, {
      camera, request, style: "textured", onState: setState,
      resize(width, height) {
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
      },
      frame(stream) {
        const { x, y, z, dirX, dirZ } = at.current;
        camera.position.set(x, y + EYE_M, z);
        camera.lookAt(x + dirX * LOOK_AHEAD_M, y, z + dirZ * LOOK_AHEAD_M);
        camera.updateMatrixWorld();
        stream.update(x, z, false, camera);
      },
    });
    opened.scene.backgroundNode = venueSky(new THREE.Color(0x000000));
    track.current = opened;
    return () => {
      track.current = undefined;
      opened.dispose();
    };
  }, [gameId, trackId, request]);

  useEffect(() => {
    at.current = pose;
    track.current?.invalidate();
  }, [pose]);

  if (!available) return null;
  return (
    <div data-testid="track-viewpoint" data-state={state} className={className}>
      <canvas ref={canvas} aria-hidden className="absolute inset-0 h-full w-full" style={{ visibility: state === "ready" ? "visible" : "hidden" }} />
      {children}
    </div>
  );
}
