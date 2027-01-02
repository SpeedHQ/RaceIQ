import { afterAll, beforeAll, expect, test } from "bun:test";
import { setTimeout as sleep } from "node:timers/promises";
import { playCountdownTone } from "../../src/media/sound";

const original = { AudioContext: globalThis.AudioContext, localStorage: globalThis.localStorage };
beforeAll(() => { globalThis.localStorage = { getItem: () => null } as unknown as Storage; });
afterAll(() => { Object.assign(globalThis, original); });

test("a countdown tone holds its level until just before it ends", () => {
  const points: { value: number; at: number }[] = [];
  const schedule = (value: number, at: number) => points.push({ value, at });
  const node = { connect: (next: unknown) => next };
  globalThis.AudioContext = class {
    state = "running";
    currentTime = 10;
    destination = node;
    close = async () => {};
    createOscillator = () => ({ ...node, frequency: { value: 0 }, start() {}, stop() {} });
    createGain = () => ({ ...node, gain: { setValueAtTime: schedule, linearRampToValueAtTime: schedule, exponentialRampToValueAtTime: schedule } });
  } as unknown as typeof AudioContext;
  playCountdownTone(880, 0.12);
  const peak = Math.max(...points.map(({ value }) => value));
  expect(peak).toBeGreaterThan(0);
  expect(points.findLast(({ value }) => value === peak)!.at).toBeGreaterThan(10.1);
});

test("a context whose clock stands still is replaced for the next tone", async () => {
  await sleep(450);
  const opened: { closed: boolean }[] = [];
  const node = { connect: (next: unknown) => next };
  const param = { setValueAtTime() {}, linearRampToValueAtTime() {} };
  globalThis.AudioContext = class {
    state = "running";
    currentTime = 5;
    destination = node;
    closed = false;
    constructor() { opened.push(this); }
    close = async () => { this.closed = true; };
    createOscillator = () => ({ ...node, frequency: { value: 0 }, start() {}, stop() {} });
    createGain = () => ({ ...node, gain: param });
  } as unknown as typeof AudioContext;
  playCountdownTone(880, 0.12);
  await sleep(450);
  playCountdownTone(880, 0.12);
  expect(opened.map(({ closed }) => closed)).toEqual([true, false]);
});
