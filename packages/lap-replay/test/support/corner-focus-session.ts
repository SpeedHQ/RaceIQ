import type { SpectateController, SpectateSnapshot } from "@raceiq/lap-replay-contracts";

export function fakeController(aDistance = 0, bDistance = 0) {
  const calls: string[] = [];
  let a = aDistance;
  let b = bDistance;
  let seeking = false;
  let generation = 0;
  const listeners = new Set<() => void>();
  const snapshot = (): SpectateSnapshot =>
    ({
      time: 0, duration: 0, playing: true, speed: 1, positionLock: false, canLock: false,
      seeking, generation: 0, seekGeneration: generation,
      a: { time: 0, distance: a, pose: null, values: {} },
      b: { time: 0, distance: b, pose: null, values: {} },
    }) as SpectateSnapshot;
  const controller: SpectateController = {
    getSnapshot: snapshot,
    getFrameSnapshot: snapshot,
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    play: () => calls.push("play"),
    pause: () => calls.push("pause"),
    scrub: () => {},
    seekDistance: (value) => { generation++; calls.push(`seek:${value}`); a = value; seeking = true; listeners.forEach((l) => l()); setTimeout(() => { seeking = false; listeners.forEach((l) => l()); }, 0); },
    seekFrame: () => {},
    setSpeed: () => {},
    setPositionLock: () => {},
    setActive: () => {},
    dispose: () => {},
    sample: () => ({ a: null, b: null }),
  };
  return {
    controller,
    calls,
    externalSeek(nextA: number) { generation++; a = nextA; listeners.forEach((listener) => listener()); },
    drive(nextA: number, nextB: number) { a = nextA; b = nextB; listeners.forEach((listener) => listener()); },
  };
}
