import type { SpectateController, SpectateSnapshot } from "@raceiq/lap-replay-contracts";

export function fakeController() {
  const calls: string[] = [];
  let distance = 0;
  let seeking = false;
  let generation = 0;
  const listeners = new Set<() => void>();
  const snapshot = (): SpectateSnapshot =>
    ({ time: 0, duration: 0, playing: true, speed: 1, positionLock: false, canLock: false, seeking, generation: 0, seekGeneration: generation, a: { time: 0, distance, pose: null, values: {} }, b: null }) as SpectateSnapshot;
  const controller: SpectateController = {
    getSnapshot: snapshot,
    getFrameSnapshot: snapshot,
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    play: () => calls.push("play"),
    pause: () => { calls.push("pause"); listeners.forEach((listener) => listener()); },
    scrub: () => {},
    seekDistance: (value) => { generation++; calls.push(`seek:${value}`); distance = value; seeking = true; listeners.forEach((l) => l()); setTimeout(() => { seeking = false; listeners.forEach((l) => l()); }, 0); },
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
    externalSeek(value: number) { generation++; distance = value; listeners.forEach((listener) => listener()); },
    driveTo(value: number) { distance = value; listeners.forEach((listener) => listener()); },
  };
}
