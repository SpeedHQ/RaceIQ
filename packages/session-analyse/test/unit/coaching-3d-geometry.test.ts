import { expect, test } from "bun:test";
import type { AlignedLapTrace } from "@raceiq/analysis-core/racing/laps/alignment/types";
import type { GeneratedLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import * as THREE from "three";
import type { CornerAdvice } from "../../ui/coaching/coaching-model";
import { applyView, fitCamera } from "../../ui/review/track-focus/coaching-3d/camera-fit";
import { buildCoachTrack, distancesAlong, nearestFinder, samplePath } from "../../ui/review/track-focus/coaching-3d/coach-path";
import { buildTimeline, cornerStretch, distanceAtTime } from "../../ui/review/track-focus/coaching-3d/corner-timeline";
import { vergeEdge } from "../../ui/review/track-focus/coaching-3d/scene-objects";
import { placeSceneLabels } from "../../ui/review/track-focus/coaching-3d/label-placement";

const RADIUS = 100;
const LENGTH = 2 * Math.PI * RADIUS;
const onCircle = (radius: number, angle: number) => ({ x: radius * Math.cos(angle), z: radius * Math.sin(angle) });
const angles = (count: number, from = 0, to = 2 * Math.PI) => Array.from({ length: count }, (_, i) => from + ((to - from) * i) / count);
const lineAngles = angles(314);
const line: GeneratedLine = {
  points: lineAngles.map((angle) => { const { x, z } = onCircle(RADIUS, angle); return [x, z]; }),
  distance: lineAngles.map((angle) => angle * RADIUS), speed: lineAngles.map(() => 40), phase: lineAngles.map(() => "full"), length: LENGTH,
};

function lap(heightAt: (index: number) => number): AlignedLapTrace {
  const points = angles(600).map((angle) => onCircle(RADIUS + 3, angle));
  const all = (value: number) => new Float32Array(points.length).fill(value);
  const trace: Partial<AlignedLapTrace> = {
    lapId: 1, positionX: Float32Array.from(points, ({ x }) => x), positionY: Float32Array.from(points, (_, i) => heightAt(i)), positionZ: Float32Array.from(points, ({ z }) => z),
    speedMps: all(30), throttle: all(1), brake: all(0),
  };
  return trace as AlignedLapTrace;
}
const boundaries = { left: angles(120).map((angle) => onCircle(94, angle)), right: angles(120).map((angle) => onCircle(106, angle)) };

test("a lap driven wider than the suggested line is measured along that line, across the start", () => {
  const { target } = buildCoachTrack({ gameId: "fm-2023", line, trace: undefined, boundaries: null });
  const driven = angles(600, -0.05, 2 * Math.PI - 0.05);
  const distances = distancesAlong(driven.map((angle) => onCircle(104, angle)), target);
  driven.forEach((angle, i) => expect(Math.abs(distances[i]! - angle * RADIUS)).toBeLessThan(0.5));
});

test("a point keeps to its own branch where the road crosses itself", () => {
  const eight = (t: number) => ({ x: 300 * Math.sin(t), z: 150 * Math.sin(2 * t) });
  const steps = angles(800, 0.5, 0.5 + 2 * Math.PI);
  const nearest = nearestFinder(steps.map(eight));
  steps.forEach((t, i) => {
    const { x, z } = eight(t);
    const away = Math.abs(nearest(x + 1, z + 1) - i);
    expect(Math.min(away, steps.length - away)).toBeLessThanOrEqual(1);
  });
});

test("the road takes its height from the lap, bridges gaps in it, and lies below a recorded chassis", () => {
  const trace = lap((index) => (index > 100 && index < 120 ? Number.NaN : 50));
  const forza = buildCoachTrack({ gameId: "fm-2023", line, trace, boundaries });
  expect(forza.hasHeight).toBe(true);
  for (const { y } of [...forza.target.points, ...forza.edges!.left, ...forza.driven!.points]) expect(y).toBe(50);
  expect(buildCoachTrack({ gameId: "ac-evo", line, trace, boundaries }).target.points[0]!.y).toBeLessThan(50);
});

test("on a slope the road is level from side to side even when its edges are not paired straight across", () => {
  const climb = (angle: number) => 20 * Math.cos(angle);
  const skewed = { left: boundaries.left, right: angles(120, 0.15, 2 * Math.PI + 0.15).map((angle) => onCircle(106, angle)) };
  const { edges, target } = buildCoachTrack({ gameId: "fm-2023", line, trace: lap((index) => climb((index / 600) * 2 * Math.PI)), boundaries: skewed });
  for (const { x, y, z } of [...edges!.left, ...edges!.right, ...target.points]) expect(Math.abs(y - climb(Math.atan2(z, x)))).toBeLessThan(0.05);
});

test("a lap without heights gives a flat road", () => {
  const flat = buildCoachTrack({ gameId: "acc", line, trace: lap(() => Number.NaN), boundaries });
  expect(flat.hasHeight).toBe(false);
  for (const { y } of [...flat.target.points, ...flat.edges!.right, ...flat.driven!.points]) expect(y).toBe(0);
});

test("the ground beside a hairpin stays off the road", () => {
  const hairpin = (radius: number) => [
    ...Array.from({ length: 20 }, (_, i) => ({ x: radius, y: 0, z: -60 + i * 3 })),
    ...angles(30, 0, Math.PI).map((angle) => ({ ...onCircle(radius, angle), y: 0 })),
    ...Array.from({ length: 20 }, (_, i) => ({ x: -radius, y: 0, z: -i * 3 })),
  ];
  const inner = hairpin(6), outer = hairpin(16);
  for (const { x, z } of vergeEdge(inner, outer)) expect(z > 0 ? Math.hypot(x, z) : Math.abs(x)).toBeLessThan(6);
  const paired = (shift: number) => inner.map((_, i) => inner[Math.min(inner.length - 1, i + shift)]!);
  const outside = vergeEdge(outer, paired(12));
  outside.forEach(({ x, z }, i) => expect(Math.hypot(x - outer[i]!.x, z - outer[i]!.z)).toBeCloseTo(13, 5));
});

test("distances before the start and past the finish are the same places on the lap", () => {
  const { target } = buildCoachTrack({ gameId: "fm-2023", line, trace: undefined, boundaries: null });
  const before = samplePath(target, -30), inside = samplePath(target, LENGTH - 30), after = samplePath(target, 2 * LENGTH - 30);
  expect(before.x).toBeCloseTo(inside.x, 6);
  expect(after.z).toBeCloseTo(inside.z, 6);
});

const corner = (over: Partial<CornerAdvice>): CornerAdvice => ({
  corner: 0, label: "T1", habit: null, brake: { target: 950, yours: 930 }, minSpeed: { target: 90, yours: 85 }, apexDistance: 20, throttle: { target: 60, yours: 80 }, ...over,
});

test("a corner at the start line stays one stretch of road", () => {
  expect(cornerStretch(corner({}), 1000)).toEqual({ apex: 20, brake: { target: -50, yours: -70 }, throttle: { target: 60, yours: 80 }, from: -140, to: 150 });
});

test("a corner without a brake or throttle point is shown around its apex", () => {
  const none = { target: null, yours: null };
  expect(cornerStretch(corner({ apexDistance: 400, brake: none, throttle: none }), 1000)).toMatchObject({ from: 330, to: 470 });
});

test("playback follows the speed at each distance and never stalls", () => {
  const steady = buildTimeline(() => 20, 100, 200);
  expect(steady.time.at(-1)).toBeCloseTo(5, 6);
  expect(distanceAtTime(steady, 2.5)).toBeCloseTo(150, 6);
  expect(distanceAtTime(steady, -1)).toBe(100);
  expect(distanceAtTime(steady, 60)).toBe(200);
  expect(buildTimeline(() => 0, 0, 10).time.at(-1)).toBeFinite();
});

test("the fitted camera shows every point beside the panels", () => {
  const points = [[0, 0, 0], [120, 5, 40], [180, 0, 160], [60, -4, 90]].map(([x, y, z]) => new THREE.Vector3(x, y, z));
  const covered = { width: 1400, height: 800, insets: { left: 14, right: 340, top: 70, bottom: 90 } };
  for (const view of [covered, { width: 360, height: 440, insets: { left: 14, right: 14, top: 60, bottom: 14 } }]) {
    const camera = new THREE.PerspectiveCamera(42, 1, 1, 6000);
    applyView(camera, view);
    const { position, target } = fitCamera(camera, points, new THREE.Vector3(-0.8, 0.62, -0.1).normalize(), view, 24);
    camera.position.copy(position);
    camera.lookAt(target);
    camera.updateMatrixWorld(true);
    for (const point of points) {
      const screen = point.clone().project(camera);
      const x = ((screen.x + 1) / 2) * view.width, y = ((1 - screen.y) / 2) * view.height;
      expect(x).toBeGreaterThan(view.insets.left);
      expect(x).toBeLessThan(view.width - view.insets.right);
      expect(y).toBeGreaterThan(view.insets.top);
      expect(y).toBeLessThan(view.height - view.insets.bottom);
    }
  }
});

test("labels of close points stay apart, beside the panels and off the road", () => {
  const box = { width: 120, height: 44, visible: true };
  const view = { width: 900, height: 600, insets: { left: 14, right: 340, top: 60, bottom: 90 } };
  const anchors = [{ ...box, x: 300, y: 300 }, { ...box, x: 306, y: 304 }, { ...box, x: 312, y: 298 }, { ...box, x: 555, y: 70 }, { ...box, x: 200, y: 200, visible: false }];
  const road = Array.from({ length: 12 }, (_, i) => ({ x: 300, y: 300 - i * 6 }));
  const places = placeSceneLabels(anchors, road, view);
  expect(places[4]).toBeNull();
  const shown = places.slice(0, 4).map((place) => place!);
  shown.forEach((a, i) => {
    expect(a.x).toBeGreaterThanOrEqual(14);
    expect(a.x + box.width).toBeLessThanOrEqual(560);
    expect(a.y).toBeGreaterThanOrEqual(60);
    for (const b of shown.slice(i + 1)) expect(Math.abs(a.x - b.x) >= box.width || Math.abs(a.y - b.y) >= box.height).toBe(true);
  });
  const single = placeSceneLabels([anchors[0]!], road, view)[0]!;
  expect(road.some(({ x, y }) => x > single.x && x < single.x + box.width && y > single.y && y < single.y + box.height)).toBe(false);
});
