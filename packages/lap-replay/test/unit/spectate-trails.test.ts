import { expect, test } from "bun:test";
import * as THREE from "three";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { trailColorFromState } from "@raceiq/scene-3d/wireframe-utils";
import { createFullTireTrail, disposeTireTrailResource, type TireTrailResource } from "@raceiq/scene-3d/wireframe/TireTrails";
import { SpectateSceneRuntime } from "../../ui/SpectateSceneRuntime"
import type { SpectateReading, SpectateSample } from "../../contracts/spectate"

initGameAdapters();

type TrailProbe = { updateTrail(side: 0 | 1, reading: SpectateReading | null): void; trails: [TireTrailResource | null, TireTrailResource | null]; slots: { groundLift?: number }[] };
const sample = (time: number, x: number, run = 0): SpectateSample => ({ time, distance: x, run, values: {
  "motion.position-x": x, "motion.position-y": 0, "motion.position-z": 0, "motion.yaw": Math.PI / 2,
} });

test("full-lap tire trails retain distant wheel contacts without joining recorded gaps", () => {
  const samples = [sample(0, 10), sample(0.05, 11), sample(2, 100), sample(2.05, 101), sample(2.1, 200, 1), sample(2.15, 201, 1)];
  const trail = createFullTireTrail(new THREE.Scene(), {
    modelPath: "", halfWheelbase: 1.5, halfFrontTrack: 0.8, halfRearTrack: 0.8, bodyLength: 4, tireRadius: 0.34,
  }, samples, {
    gameId: "f1-2025", origin: { x: -10, y: 20, z: 0 }, flipX: true,
    elevations: [20, 21, 22, 23, 24, 25], maximumGap: 0.1,
  });
  try {
    expect(trail.mesh.count).toBe(12);
    const matrix = new THREE.Matrix4();
    trail.mesh.getMatrixAt(0, matrix);
    const first = new THREE.Vector3().setFromMatrixPosition(matrix);
    expect(new THREE.Vector3().setFromMatrixScale(matrix).x).toBeCloseTo(0.025, 5);
    expect(first.x).toBeCloseTo(-2, 5);
    // Front axle 1.5 m ahead of the centre on a 1:1 climb sits 1.5 m higher than the path.
    expect(first.y).toBeCloseTo(1.58, 5);
    expect(Math.abs(first.z)).toBeCloseTo(0.8, 5);
    trail.mesh.getMatrixAt(8, matrix);
    const last = new THREE.Vector3().setFromMatrixPosition(matrix);
    expect(last.x).toBeCloseTo(-192, 5);
    expect(last.y).toBeCloseTo(5.58, 5);
  } finally {
    disposeTireTrailResource(trail);
  }
});

function probe(samples: SpectateSample[], motionSamples?: SpectateSample[], gameId = "f1-2025", wheelCenters?: [number, number, number][]): TrailProbe {
  return Object.assign(Object.create(SpectateSceneRuntime.prototype) as TrailProbe, {
    scene: new THREE.Scene(), origin: new THREE.Vector3(), tireTrailMode: "short",
    trails: [null, null], trailFrames: [[], []],
    pair: { gameId, a: { samples, motionSamples }, b: { samples, motionSamples } },
    slots: [{ config: { carModel: { halfWheelbase: 1.5, halfFrontTrack: 0.8, halfRearTrack: 0.8, frontTireRadius: 0.31, rearTireRadius: 0.36, wheelCenters } } }],
    trailHeads: [{ values: {}, states: {}, freshness: {} }, { values: {}, states: {}, freshness: {} }],
  });
}
function draw(runtime: TrailProbe, time: number, x: number, y = 0) {
  runtime.updateTrail(0, { time, distance: x, pose: { x, y, z: 0, yaw: Math.PI / 2 }, values: sample(time, x).values });
  const mesh = runtime.trails[0]!.mesh;
  mesh.updateMatrixWorld(true);
  const matrix = new THREE.Matrix4();
  let head = -Infinity;
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, matrix);
    for (const end of [-0.5, 0.5]) {
      head = Math.max(head, new THREE.Vector3(0, 0, end).applyMatrix4(matrix).applyMatrix4(mesh.matrixWorld).x);
    }
  }
  return { head, mesh };
}

test("Spectate tire trails follow interpolated wheels between recorded ticks", () => {
  const samples = [sample(0, 0), sample(0.1, 1), sample(0.2, 2), sample(0.3, 3), sample(0.4, 4)];
  const runtime = probe(samples);
  try {
    for (const time of [0.21, 0.24, 0.29, 0.3, 0.31, 0.35, 0.4, 0.25]) {
      const { head, mesh } = draw(runtime, time, time * 10);
      expect(mesh.visible).toBe(true);
      expect(head).toBeCloseTo(time * 10 + 1.5, 5);
    }
    expect(samples.map(frame => frame.values["motion.position-x"])).toEqual([0, 1, 2, 3, 4]);
  } finally { for (const trail of runtime.trails) if (trail) disposeTireTrailResource(trail); }
});

test("ACC front-right and rear-left grip trails stay on their physical wheels", () => {
  const samples = [sample(0, 0), sample(0.1, 1), sample(0.2, 2)];
  for (const frame of samples) Object.assign(frame.values, {
    "motion.speed": 10, "inputs.steer": 0, "tires.wheel-rotation-speed": [30, 30, 30, 30],
    "tires.tire-slip-angle": [0.5, 0, 0, 0.5],
  });
  const runtime = probe(samples, undefined, "acc");
  try {
    const { mesh } = draw(runtime, 0.2, 2);
    const corners = new Set<string>();
    const color = new THREE.Color(), position = new THREE.Vector3(), matrix = new THREE.Matrix4();
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      position.setFromMatrixPosition(matrix).applyMatrix4(mesh.matrixWorld);
      const front = position.x > 1, right = position.z > 0;
      corners.add(`${front}:${right}`);
      mesh.getColorAt(i, color);
      const expected = trailColorFromState("nominal", 0, front === right ? 0 : 2);
      expect(color.toArray()).toEqual(expected.toArray().map(Math.fround));
    }
    expect(corners.size).toBe(4);
  } finally { for (const trail of runtime.trails) if (trail) disposeTireTrailResource(trail); }
});

test("F1 reflected trails follow recorded lateral travel and end at the rendered wheel mounts", () => {
  const samples = [sample(0, 0), sample(0.1, 1), sample(0.2, 2)];
  samples.forEach((s, i) => { s.values["motion.position-z"] = i - 2; });
  for (const s of samples) s.values["tires.tire-slip-angle"] = [0.5, 0, 0, 0];
  const runtime = Object.assign(probe(samples), { flipSceneX: true });
  try {
    const { mesh } = draw(runtime, 0.2, 2);
    const matrix = new THREE.Matrix4();
    expect(mesh.count).toBe(8);
    for (let wheel = 0; wheel < 4; wheel++) {
      // At reflected yaw -π, car-local left (-Z) points toward world +Z.
      const mountZ = wheel % 2 === 0 ? 0.8 : -0.8;
      const mountX = wheel < 2 ? -1.5 : 1.5;
      for (let step = 0; step < 2; step++) {
        mesh.getMatrixAt(wheel * 2 + step, matrix);
        const end = new THREE.Vector3(0, 0, 0.5).applyMatrix4(matrix).applyMatrix4(mesh.matrixWorld);
        expect(end.x).toBeCloseTo(-(step + 1) + mountX);
        expect(end.z).toBeCloseTo(step - 1 + mountZ);
        const color = new THREE.Color();
        mesh.getColorAt(wheel * 2 + step, color);
        const frontLeft = end.x < -(step + 1) && end.z > step - 1;
        expect(color.toArray()).toEqual(trailColorFromState("nominal", 0, frontLeft ? 2 : 0).toArray().map(Math.fround));
      }
    }
  } finally { for (const trail of runtime.trails) if (trail) disposeTireTrailResource(trail); }
});

test("Spectate trails use distinct F1 motion history without bridging new runs", () => {
  const motion = [sample(0, 0), sample(0.1, 1), sample(0.3, 3), sample(1.3, 13, 1), sample(1.4, 14, 1)];
  const runtime = probe([motion[0]!, motion[1]!, sample(0.2, 1), ...motion.slice(2)], motion);
  try {
    const { head } = draw(runtime, 0.25, 2.5);
    expect(head).toBeCloseTo(4, 5);
    expect(draw(runtime, 1.3, 13).mesh.visible).toBe(false);
    expect(draw(runtime, 0.5, 5).mesh.visible).toBe(false);
    runtime.updateTrail(0, null);
    expect(runtime.trails[0]!.mesh.visible).toBe(false);
  } finally { for (const trail of runtime.trails) if (trail) disposeTireTrailResource(trail); }
});

test("Spectate trail follows a crest through the interpolated downhill segment at the front axle", () => {
  const samples = [sample(0, 0), sample(1, 1), sample(2, 2)];
  samples[1]!.values["motion.position-y"] = 1;
  const runtime = probe(samples);
  try {
    const matrix = new THREE.Matrix4();
    const heights = (drop: number) => {
      const { mesh } = draw(runtime, 1.5, 1.5, 0.5);
      // Front-left axle is 1.5 m ahead of the centre path: higher on the climb, lower past the crest.
      for (const [segment, start, end, rise] of [[0, 0, 1, 1.5], [1, 1, 0.5, -1.5]] as const) {
        mesh.getMatrixAt(segment, matrix);
        for (const [z, height] of [[-0.5, start], [0.5, end]] as const) {
          const point = new THREE.Vector3(0, 0, z).applyMatrix4(matrix).applyMatrix4(mesh.matrixWorld);
          expect(point.y).toBeCloseTo(height + rise - drop, 5);
        }
      }
    };
    heights(0.42);
    // A catalogue car lifted onto the recorded-height track leaves its trail on that track.
    runtime.slots[0]!.groundLift = 0.33;
    heights(0);
  } finally { for (const trail of runtime.trails) if (trail) disposeTireTrailResource(trail); }
});

const authoredCenters: [number, number, number][] = [[1.6, 0.05, -0.86], [1.65, 0.04, 0.82], [-1.64, -0.02, -0.9], [-1.61, -0.01, 0.88]];
test.each([false, true])("AC EVO banked trail endpoints match wheel contacts (authored mounts: %s)", authored => {
  const samples = [sample(0, 0), sample(1, 1), sample(2, 2)];
  const runtime = probe(samples, undefined, "ac-evo", authored ? authoredCenters : undefined);
  const pose = { x: 2.5, y: 4, z: 0.2, yaw: 1.2, pitch: 0.12, roll: 0.08 };
  try {
    runtime.updateTrail(0, { time: 2.5, distance: 2.5, pose, values: {} });
    const mesh = runtime.trails[0]!.mesh;
    mesh.updateMatrixWorld(true);
    expect(mesh.count).toBe(12);
    const orientation = new THREE.Euler(pose.roll, pose.yaw - Math.PI / 2, pose.pitch, "YZX");
    const matrix = new THREE.Matrix4();
    for (let wheel = 0; wheel < 4; wheel++) {
      const front = wheel < 2;
      const [x, y, z] = authored ? authoredCenters[wheel]! : [front ? 1.5 : -1.5, 0, wheel % 2 === 0 ? -0.8 : 0.8];
      const expected = new THREE.Vector3(x, y - (front ? 0.31 : 0.36), z)
        .applyEuler(orientation).add(new THREE.Vector3(pose.x, pose.y, pose.z));
      mesh.getMatrixAt(wheel * 3 + 2, matrix);
      const point = new THREE.Vector3(0, 0, 0.5).applyMatrix4(matrix).applyMatrix4(mesh.matrixWorld);
      expect(point.distanceTo(expected)).toBeLessThan(1e-5);
    }
  } finally { for (const trail of runtime.trails) if (trail) disposeTireTrailResource(trail); }
});
