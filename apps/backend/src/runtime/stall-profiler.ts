import { mkdirSync } from "node:fs";
import { readdir, rm, writeFile } from "node:fs/promises";
import { Session, type Profiler } from "node:inspector";
import { join } from "node:path";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";

const SAMPLING_INTERVAL_US = 1_000;
const WINDOW_MARGIN_MS = 30;
const ROTATE_MS = 10_000;
const MAX_PROFILES = 20;
const LOGGED_STACKS = 6;
const LOGGED_FRAMES = 14;

function summarizeStacks(profile: Profiler.Profile, windowMs: number): { stack: string; ms: number; samples: number }[] {
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
  const parents = new Map(profile.nodes.flatMap((node) => (node.children ?? []).map((child) => [child, node.id] as const)));
  const totals = sampleTotals(profile, profile.endTime - windowMs * 1_000);
  const stacks = new Map<string, { ms: number; samples: number }>();
  for (const [id, total] of totals) {
    const stack = stackOf(id, nodes, parents);
    const merged = stacks.get(stack) ?? { ms: 0, samples: 0 };
    merged.ms += total.ms;
    merged.samples += total.samples;
    stacks.set(stack, merged);
  }
  return [...stacks].map(([stack, total]) => ({ stack, ...total })).sort((a, b) => b.samples - a.samples);
}

function sampleTotals(profile: Profiler.Profile, windowStart: number): Map<number, { ms: number; samples: number }> {
  const totals = new Map<number, { ms: number; samples: number }>();
  let time = profile.startTime;
  for (const [index, id] of (profile.samples ?? []).entries()) {
    const delta = profile.timeDeltas?.[index] ?? 0;
    time += delta;
    if (time < windowStart) continue;
    const total = totals.get(id) ?? { ms: 0, samples: 0 };
    total.ms += Math.min(delta, time - windowStart) / 1_000;
    total.samples++;
    totals.set(id, total);
  }
  return totals;
}

function stackOf(id: number, nodes: Map<number, Profiler.ProfileNode>, parents: Map<number, number>): string {
  const frames: string[] = [];
  for (let current: number | undefined = id; current !== undefined && frames.length < LOGGED_FRAMES; current = parents.get(current)) {
    const frame = nodes.get(current)?.callFrame;
    if (!frame || frame.functionName === "(root)") continue;
    frames.push(`${frame.functionName || "(anonymous)"}@${frame.url.split(/[\\/]/).at(-1)}:${frame.lineNumber + 1}`);
  }
  return frames.join(" < ");
}

async function saveProfile(directory: string, file: string, profile: Profiler.Profile): Promise<void> {
  const oldestFirst = (await readdir(directory)).filter((name) => name.endsWith(".cpuprofile")).sort();
  for (const name of oldestFirst.slice(0, Math.max(0, oldestFirst.length - MAX_PROFILES + 1))) await rm(join(directory, name), { force: true });
  await writeFile(file, JSON.stringify(profile));
}

export function startStallProfiler() {
  const directory = join(resolveDataDir(), "stall-profiles");
  mkdirSync(directory, { recursive: true });
  const session = new Session();
  session.connect();
  session.post("Profiler.enable");
  session.post("Profiler.setSamplingInterval", { interval: SAMPLING_INTERVAL_US });
  session.post("Profiler.start");
  let startedAt = performance.now();

  const restart = (onProfile?: (profile: Profiler.Profile) => void) => {
    session.post("Profiler.stop", (error, result) => {
      if (error) console.warn("[StallProfiler] Could not read profile:", error);
      else onProfile?.(result.profile);
    });
    session.post("Profiler.start");
    startedAt = performance.now();
  };

  return {
    capture(blockedMs: number) {
      restart((profile) => {
        const file = join(directory, `${new Date().toISOString().replaceAll(":", "-")}-${Math.round(blockedMs)}ms.cpuprofile`);
        const stacks = summarizeStacks(profile, blockedMs + WINDOW_MARGIN_MS);
        const lines = stacks.slice(0, LOGGED_STACKS).map(({ stack, ms, samples }) => `  ${samples} samples, ${ms.toFixed(0)}ms ${stack}`);
        console.warn(`[StallProfiler] ${Math.round(blockedMs)}ms block, profile ${file}\n${lines.join("\n")}`);
        void saveProfile(directory, file, profile).catch((error) => console.warn("[StallProfiler] Could not save profile:", error));
      });
    },
    rotateIfDue() {
      if (performance.now() - startedAt > ROTATE_MS) restart();
    },
    stop() {
      session.post("Profiler.stop");
      session.disconnect();
    },
  };
}
