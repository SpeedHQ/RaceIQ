import * as THREE from "three";
import type { SpectateLap, SpectateSnapshot } from "@raceiq/lap-replay-contracts";
import { fieldAxis, fieldCursor, lapFraction, ReplayFieldView, type FieldUpdate, type FieldWindow, type LapFraction } from "./replay-field";

const CAR_LENGTH_M = 4.6;
const CAR_HEIGHT_M = 1.2;
const CAR_WIDTH_M = 1.9;
const MINIMUM_LENGTH_PIXELS = 9;

/** Every field car in one draw call, below A and B: it renders first and leaves no depth behind. */
export class ReplayFieldCars {
  readonly mesh: THREE.InstancedMesh<THREE.BoxGeometry, THREE.MeshLambertMaterial>;
  readonly view: ReplayFieldView;
  readonly lapCount: number;
  private windows: readonly FieldWindow[] = [];
  private fraction: LapFraction | null;

  constructor(lapCount: number, lap: SpectateLap, color: string) {
    this.lapCount = lapCount;
    this.view = new ReplayFieldView(lapCount);
    this.fraction = lapFraction(lap);
    this.mesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(CAR_LENGTH_M, CAR_HEIGHT_M, CAR_WIDTH_M).translate(0, CAR_HEIGHT_M / 2, 0),
      new THREE.MeshLambertMaterial({ color, depthWrite: false }), lapCount);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1;
    this.mesh.visible = false;
  }

  setWindows(windows: FieldUpdate["windows"]) { this.windows = windows; }
  setLap(lap: SpectateLap) { this.fraction = lapFraction(lap); }

  /** Returns the number of cars drawn. */
  update(snapshot: SpectateSnapshot, origin: THREE.Vector3, metresPerPixel: number): number {
    const axis = fieldAxis(snapshot, this.fraction);
    const count = this.view.read(this.windows, axis, fieldCursor(axis, snapshot.time, this.fraction));
    const scale = Math.max(1, MINIMUM_LENGTH_PIXELS * metresPerPixel / CAR_LENGTH_M);
    const { poses, visible } = this.view;
    const matrices = this.mesh.instanceMatrix.array;
    let offset = 0;
    for (let lap = 0; lap < visible.length; lap++) {
      if (!visible[lap]) continue;
      const pose = lap * 4, yaw = poses[pose + 3]! - Math.PI / 2;
      const cos = Math.cos(yaw) * scale, sin = Math.sin(yaw) * scale;
      matrices[offset] = cos;
      matrices[offset + 1] = 0;
      matrices[offset + 2] = -sin;
      matrices[offset + 3] = 0;
      matrices[offset + 4] = 0;
      matrices[offset + 5] = scale;
      matrices[offset + 6] = 0;
      matrices[offset + 7] = 0;
      matrices[offset + 8] = sin;
      matrices[offset + 9] = 0;
      matrices[offset + 10] = cos;
      matrices[offset + 11] = 0;
      matrices[offset + 12] = poses[pose]! - origin.x;
      matrices[offset + 13] = poses[pose + 1]! - origin.y;
      matrices[offset + 14] = poses[pose + 2]! - origin.z;
      matrices[offset + 15] = 1;
      offset += 16;
    }
    this.mesh.count = count;
    this.mesh.visible = count > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    return count;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.dispose();
  }
}
