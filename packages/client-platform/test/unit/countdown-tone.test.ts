import { afterAll, beforeAll, expect, test } from "bun:test";
import { setTimeout as sleep } from "node:timers/promises";
import { playCountdownTone } from "../../src/media/sound";

const original = { AudioContext: globalThis.AudioContext, localStorage: globalThis.localStorage };
beforeAll(() => { globalThis.localStorage = { getItem: () => null } as unknown as Storage; });
afterAll(() => { Object.assign(globalThis, original); });

test("a context whose clock stands still is replaced for the next tone", async () => {
  await sleep(450);
  const opened: { closed: boolean }[] = [];
  const node = { connect: (next: unknown) => next };
  const param = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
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
