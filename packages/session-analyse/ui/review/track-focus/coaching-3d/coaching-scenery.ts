import * as THREE from "three";
import { loadInstalledVenue, type VenueSource } from "@raceiq/scene-3d/rendering/venue-source";
import { streamVenue, type VenueRequest, type VenueStream } from "@raceiq/scene-3d/rendering/venue-stream";

/** The installed game's track around the scene. Stays hidden until its road is there, and for good when it cannot be loaded. */
export class CoachingScenery {
  readonly root = new THREE.Group();
  private readonly abort = new AbortController();
  private stream: VenueStream | undefined;

  constructor(source: VenueSource, { request, drivenLine, invalidate, onRoad }: {
    request: VenueRequest;
    drivenLine: { x: number; z: number }[];
    invalidate: () => void;
    onRoad: (visible: boolean) => void;
  }) {
    this.root.visible = false;
    const { signal } = this.abort;
    void loadInstalledVenue(source, signal, request).then(({ venue, resourceBase }) => {
      signal.throwIfAborted();
      this.stream = streamVenue(this.root, venue, {
        resourceBase, request, invalidate, drivenLines: [drivenLine], style: "textured",
        onProgress: ({ roadVisible }) => {
          if (signal.aborted || this.root.visible === roadVisible) return;
          this.root.visible = roadVisible;
          onRoad(roadVisible);
        },
      });
      invalidate();
    }).catch((error: unknown) => {
      if (!signal.aborted) console.warn("[Coaching 3D] Track scenery unavailable", error);
    });
  }

  update(focus: THREE.Vector3, camera: THREE.Camera, wholeTrack: boolean, cars: readonly THREE.Vector3[]): void {
    this.stream?.update(focus.x, focus.z, wholeTrack, camera);
    this.stream?.reveal(camera.position, cars);
  }

  dispose(): void {
    this.abort.abort();
    this.stream?.dispose();
    this.stream = undefined;
    this.root.removeFromParent();
  }
}
